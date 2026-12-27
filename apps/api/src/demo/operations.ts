/**
 * What the demo shows of the product's templates, and of the base that
 * uses every kind of field.
 */
import { AppError, findTemplate, type BaseTemplate } from "@tableurdb/core";
import { FIELD_TYPES_BASE } from "./showcase.js";
import {
  type BaseUses,
  type CircuitStep,
  chart,
  figure,
  formOf,
  pivot,
  rowsOfView,
  stepsByRow,
  tell,
  when,
} from "./uses.js";

function shipped(id: string): BaseTemplate {
  const template = findTemplate(id);
  if (!template) throw new AppError("no_row", id);
  return template;
}

const coordinate = (name: string, label: string) =>
  ({
    name,
    label,
    fieldType: "number",
    config: { number: { precision: 2 } },
  }) as const;

const SENT: readonly CircuitStep[] = [{ key: "submit", by: "editor" }];
const REVIEWED: readonly CircuitStep[] = [
  ...SENT,
  { key: "approve", by: "validator" },
];
/** A simple review: an owner or a validator approves. */
const REVIEW = { shipped: "simple_review" } as const;

const ONCE: readonly CircuitStep[] = [...SENT, { key: "approve_first" }];
const TWICE: readonly CircuitStep[] = [
  ...ONCE,
  { key: "approve_second", by: "approver" },
];

const CRM: BaseUses = {
  template: shipped("crm"),
  folder: { name: "Sales", tables: ["Companies", "Deals"] },
  relations: [
    {
      table: "Contacts",
      to: "Deals",
      name: "deals",
      label: "Deals",
      inverseName: "contacts",
      inverseLabel: "Contacts",
      kind: "many_to_many",
      links: {
        "Inès Martin": ["Production line"],
        "Paul Durand": ["Annual audit", "Citizen portal"],
      },
    },
  ],
  computed: [
    { table: "Deals", label: "City", relation: "company", target: "city" },
    {
      table: "Companies",
      label: "Open deals",
      relation: "deals",
      target: "title",
      fn: "count",
      filter: when("stage", "is_none_of", ["Won", "Lost"]),
    },
  ],
  circuits: [
    {
      table: "Deals",
      ...REVIEW,
      steps: stepsByRow({
        "Citizen portal": REVIEWED,
        "Production line": SENT,
      }),
    },
  ],
  views: [
    {
      table: "Companies",
      name: "By industry",
      type: "kanban",
      config: { stackColumn: "industry" },
    },
    {
      table: "Companies",
      name: "Cards",
      type: "gallery",
      config: {
        titleColumn: "name",
        colorColumn: "industry",
        cardFields: ["city", "website"],
      },
    },
    {
      table: "Contacts",
      name: "Add a contact",
      type: "form",
      config: formOf("Add a contact", ["name", "email"], ["phone", "role"]),
    },
    {
      table: "Deals",
      name: "Not lost",
      type: "grid",
      config: { filter: when("stage", "is_not", "Lost") },
    },
  ],
  viewSettings: [
    {
      table: "Deals",
      view: "Grid",
      patch: {
        description: "The pipeline as a grid, the largest deal first.",
        sort: [{ column: "amount", direction: "desc" }],
        aggregations: { amount: "sum" },
        frozenColumns: 1,
        color: {
          mode: "rules",
          rules: [
            { filter: when("stage", "is", "Won"), color: "green" },
            { filter: when("amount", "gt", 20_000), color: "blue" },
          ],
        },
        format: [
          {
            filter: when("stage", "is", "Won"),
            fields: ["stage", "amount"],
            style: { fill: "green", bold: true },
          },
        ],
      },
    },
  ],
  readerRules: [{ table: "Contacts", hidden: "email" }],
  comments: [
    {
      table: "Deals",
      row: "Annual audit",
      field: "amount",
      thread: [{ by: "commenter", says: "Checked against the quote." }],
    },
  ],
  dashboards: [
    {
      name: "Pipeline",
      description: "Amounts by stage, and the deals themselves.",
      widgets: [
        figure(4, "Deals", "Deals", { column: "title", fn: "count_all" }),
        figure(4, "Total amount", "Deals", { column: "amount", fn: "sum" }),
        figure(4, "Amount of the last deal to close", "Deals", {
          column: "amount",
          fn: "last",
          orderBy: "expected_close",
        }),
        chart("Weighted amount by stage", "Deals", "bar_horizontal", {
          groupBy: "stage",
          column: "weighted_amount",
          fn: "sum",
        }),
        pivot("Amount by stage", "Deals", {
          rowsBy: "stage",
          column: "amount",
          fn: "sum",
        }),
        // A deal lost left the path: it reached none of the last stages.
        chart(
          "From lead to won",
          "Deals",
          "funnel",
          { groupBy: "stage" },
          "Not lost",
        ),
        chart(
          "Amount that reached each stage",
          "Deals",
          "funnel",
          { groupBy: "stage", column: "amount", fn: "sum" },
          "Not lost",
        ),
        rowsOfView("The pipeline", "Deals", "Pipeline"),
      ],
    },
  ],
  automations: (ids) => [
    {
      table: "Deals",
      name: "A deal is recorded",
      trigger: { type: "row_created" },
      actions: [tell(ids, ["editor"], "{{title}} joined the pipeline.")],
    },
    {
      table: "Deals",
      name: "A deal is won",
      trigger: { type: "enters_filter", filter: when("stage", "is", "Won") },
      actions: [{ type: "update_record", values: { probability: "100" } }],
    },
    {
      table: "Deals",
      name: "A deal is approved",
      trigger: { type: "step_taken", transition: "approve" },
      actions: [tell(ids, ["editor"], "{{title}} is approved.")],
    },
  ],
  links: [{ view: ["Deals", "Pipeline"], copy: true }],
};

const PROJECTS: BaseUses = {
  template: shipped("projects"),
  folder: { name: "Delivery", tables: ["Projects", "Tasks"] },
  relations: [
    {
      table: "Tasks",
      to: "Tasks",
      name: "follows",
      label: "Follows",
      inverseName: "leads_to",
      inverseLabel: "Leads to",
      kind: "one_to_many",
      links: {
        Integration: ["Mockups"],
        "Acceptance testing": ["Integration"],
      },
    },
  ],
  computed: [
    {
      table: "Tasks",
      label: "Project status",
      relation: "project",
      target: "status",
    },
    {
      table: "Projects",
      label: "Tasks still open",
      relation: "tasks",
      target: "task",
      fn: "count",
      filter: when("status", "is_not", "Done"),
    },
  ],
  circuits: [
    {
      table: "Tasks",
      ...REVIEW,
      steps: stepsByRow({ Mockups: REVIEWED, Integration: SENT }),
    },
  ],
  views: [
    {
      table: "Tasks",
      name: "In order",
      type: "list",
      config: {
        description: "Each task under the one it follows.",
        parentColumn: "follows",
      },
    },
    {
      table: "Tasks",
      name: "Timeline",
      type: "timeline",
      config: { startColumn: "due_date", dependencyColumn: "follows" },
    },
    {
      table: "Tasks",
      name: "Calendar",
      type: "calendar",
      config: { startColumn: "due_date" },
    },
  ],
  comments: [
    {
      table: "Tasks",
      row: "Acceptance testing",
      thread: [
        { by: "commenter", says: "The test plan waits for the integration." },
      ],
    },
  ],
  dashboards: [
    {
      name: "Delivery",
      description: "Hours by week and by status, and the projects.",
      widgets: [
        figure(6, "Tasks", "Tasks", { column: "task", fn: "count_all" }),
        figure(6, "Hours estimated", "Tasks", {
          column: "estimation",
          fn: "sum",
        }),
        chart("Hours due by week", "Tasks", "area", {
          groupBy: "due_date",
          period: "week",
          column: "estimation",
          fn: "sum",
        }),
        pivot("Hours by status", "Tasks", {
          rowsBy: "status",
          column: "estimation",
          fn: "sum",
        }),
        rowsOfView("Projects", "Projects", "Timeline"),
      ],
    },
  ],
  automations: (ids) => [
    {
      table: "Projects",
      name: "A project starts with its plan",
      trigger: { type: "row_created" },
      actions: [
        {
          type: "create_record",
          tableId: ids.table("Tasks"),
          values: { task: "Plan {{name}}", status: "To do" },
        },
      ],
    },
  ],
};

const INVENTORY: BaseUses = {
  template: shipped("inventory"),
  folder: { name: "Stock", tables: ["Suppliers", "Products"] },
  settings: [
    { table: "Products", name: "reference", config: { appearance: "barcode" } },
  ],
  computed: [
    {
      table: "Products",
      label: "Order from",
      relation: "supplier",
      target: "email",
    },
    {
      table: "Suppliers",
      label: "Mean stock",
      relation: "products",
      target: "stock",
      fn: "avg",
    },
  ],
  views: [
    {
      table: "Products",
      name: "To reorder",
      type: "grid",
      config: {
        description: "Products under their reorder point.",
        filter: when("to_reorder", "is", true),
        hiddenFields: ["stock_value"],
      },
    },
    {
      table: "Products",
      name: "Cards",
      type: "gallery",
      config: { titleColumn: "product" },
    },
    {
      table: "Products",
      name: "Add a product",
      type: "form",
      config: formOf(
        "Add a product",
        ["product", "reference"],
        ["stock", "unit_price"],
      ),
    },
  ],
  viewSettings: [
    {
      table: "Products",
      view: "Grid",
      patch: {
        description: "Stock against the reorder point.",
        color: {
          mode: "rules",
          rules: [{ filter: when("to_reorder", "is", true), color: "yellow" }],
        },
        format: [
          {
            filter: when("to_reorder", "is", true),
            fields: ["stock", "to_reorder"],
            style: { fill: "yellow", bold: true },
          },
        ],
      },
    },
  ],
  roles: { reader: "reader" },
  readerRules: [{ table: "Products", rows: when("to_reorder", "is", true) }],
  dashboards: [
    {
      name: "Stock",
      description: "What is in stock, and what to reorder.",
      widgets: [
        figure(
          6,
          "Products to reorder",
          "Products",
          { column: "product", fn: "count_all" },
          "To reorder",
        ),
        figure(6, "Value in stock", "Products", {
          column: "stock_value",
          fn: "sum",
        }),
        chart("Spread of stock", "Products", "histogram", {
          column: "stock",
          bins: 4,
        }),
        chart("Value by product", "Products", "bar", {
          groupBy: "product",
          column: "stock_value",
          fn: "sum",
        }),
      ],
    },
  ],
  automations: (ids) => [
    {
      table: "Products",
      name: "What to reorder, each morning",
      trigger: {
        type: "schedule",
        every: "day",
        at: "09:00",
        timeZone: "UTC",
      },
      actions: [
        {
          type: "for_each",
          tableId: ids.table("Products"),
          filter: when("to_reorder", "is", true),
          limit: 20,
          actions: [
            tell(
              ids,
              ["owner", "editor"],
              "{{product}}: {{stock}} left, reorder at {{reorder_point}}.",
            ),
          ],
        },
      ],
    },
  ],
};

const ISSUES: BaseUses = {
  template: shipped("bugs"),
  folder: { name: "Support", tables: ["Tickets"] },
  fields: [
    {
      table: "Tickets",
      field: {
        name: "severe",
        label: "Severe",
        fieldType: "formula",
        formulaSource: '{Severity} = "Critical"',
      },
    },
    {
      table: "Tickets",
      field: {
        name: "acknowledge",
        label: "Acknowledge",
        fieldType: "button",
        config: { button: { label: "Acknowledge", action: "run_automation" } },
      },
    },
  ],
  cells: [
    {
      table: "Tickets",
      rows: (ids) => ({
        "CSV export is empty": {
          severity: "Critical",
          assignee: [ids.person("editor")],
        },
      }),
    },
  ],
  circuits: [
    {
      table: "Tickets",
      shipped: "dual_approval",
      steps: stepsByRow({ "CSV export is empty": ONCE }),
    },
  ],
  views: [
    {
      table: "Tickets",
      name: "Cards",
      type: "gallery",
      config: { titleColumn: "title", colorColumn: "severity" },
    },
  ],
  viewSettings: [
    {
      table: "Tickets",
      view: "Grid",
      patch: {
        description: "Issues, grouped by severity.",
        groupBy: [{ column: "severity", direction: "asc" }],
        format: [
          {
            filter: when("severity", "is", "Critical"),
            fields: "row",
            style: { fill: "red" },
          },
        ],
      },
    },
  ],
  roles: { approver: "owner" },
  comments: [
    {
      table: "Tickets",
      row: "CSV export is empty",
      thread: [
        { by: "commenter", says: "Reproduced on the second try." },
        { by: "editor", says: "The fix waits for its second approval." },
      ],
    },
  ],
  automations: (ids) => [
    {
      table: "Tickets",
      name: "An issue is acknowledged",
      trigger: { type: "button", column: "acknowledge" },
      actions: [
        { type: "update_record", values: { status: "Investigating" } },
        tell(ids, ["editor"], "{{title}} is being looked at."),
      ],
    },
  ],
  links: [{ view: ["Tickets", "Report an issue"] }],
};

const EVENTS: BaseUses = {
  template: shipped("events"),
  folder: { name: "Programme", tables: ["Venues", "Sessions", "Attendees"] },
  fields: [
    { table: "Venues", field: coordinate("lat", "Latitude") },
    { table: "Venues", field: coordinate("lon", "Longitude") },
  ],
  cells: [
    {
      table: "Venues",
      rows: () => ({
        "Main hall": { lat: 45.76, lon: 4.84 },
        "Workshop room": { lat: 45.77, lon: 4.85 },
      }),
    },
  ],
  views: [
    {
      table: "Venues",
      name: "Map",
      type: "map",
      config: { latitudeColumn: "lat", longitudeColumn: "lon" },
    },
    {
      table: "Venues",
      name: "Cards",
      type: "gallery",
      config: { titleColumn: "name", cardFields: ["city", "capacity"] },
    },
    {
      table: "Sessions",
      name: "By format",
      type: "kanban",
      config: { stackColumn: "format" },
    },
    {
      table: "Sessions",
      name: "Timeline",
      type: "timeline",
      config: { startColumn: "start", endColumn: "end" },
    },
    {
      table: "Attendees",
      name: "By ticket",
      type: "kanban",
      config: { stackColumn: "ticket" },
    },
  ],
  roles: { contributor: "contributor" },
  dashboards: [
    {
      name: "Programme",
      description: "Sessions by format, and each of them.",
      widgets: [
        figure(6, "Sessions", "Sessions", { column: "title", fn: "count_all" }),
        figure(6, "Attendees", "Attendees", {
          column: "name",
          fn: "count_all",
        }),
        chart("Sessions by format", "Sessions", "pie", { groupBy: "format" }),
        rowsOfView("The sessions", "Sessions", "Calendar", 6),
      ],
    },
  ],
  links: [{ view: ["Attendees", "Register"] }],
  feeds: [["Sessions", "Calendar"]],
};

const HIRING: BaseUses = {
  template: shipped("hiring"),
  folder: { name: "Recruiting", tables: ["Positions", "Candidates"] },
  circuits: [
    {
      table: "Candidates",
      shipped: "dual_approval",
      steps: stepsByRow({ "Léa Bernard": TWICE, "Hugo Petit": ONCE }),
    },
  ],
  views: [
    {
      table: "Candidates",
      name: "Cards",
      type: "gallery",
      config: { titleColumn: "name" },
    },
    {
      table: "Candidates",
      name: "Calendar",
      type: "calendar",
      config: { startColumn: "applied_on" },
    },
  ],
  roles: {
    approver: "owner",
    contributor: "contributor",
    reader: "reader",
  },
};

const EVERY_FIELD: BaseUses = {
  template: FIELD_TYPES_BASE,
  folder: { name: "Catalog", tables: ["Kinds", "Places", "Records"] },
  fields: [
    { table: "Places", field: coordinate("lat", "Latitude") },
    { table: "Places", field: coordinate("lon", "Longitude") },
    {
      table: "Records",
      field: {
        name: "mark",
        label: "Mark done",
        fieldType: "button",
        config: { button: { label: "Mark done", action: "run_automation" } },
      },
    },
  ],
  cells: [
    {
      table: "Places",
      rows: () => ({
        "North quay": { lat: 47.21, lon: -1.55 },
        "Mill yard": { lat: 47.24, lon: -1.52 },
        "Hill station": { lat: 47.18, lon: -1.58 },
        "Canal lock": { lat: 47.22, lon: -1.49 },
      }),
    },
    {
      table: "Records",
      rows: (ids) =>
        Object.fromEntries(
          Array.from({ length: 6 }, (_, index) => [
            `Record ${index + 1}`,
            { assignee: [ids.person(index % 2 === 0 ? "owner" : "editor")] },
          ]),
        ),
    },
  ],
  circuits: [
    {
      table: "Records",
      ...REVIEW,
      // The closed ones went the whole way.
      steps: stepsByRow({
        "Record 3": REVIEWED,
        "Record 6": REVIEWED,
        "Record 2": SENT,
      }),
    },
    {
      table: "Places",
      shipped: "dual_approval",
      steps: stepsByRow({
        "North quay": TWICE,
        "Mill yard": ONCE,
        "Hill station": SENT,
      }),
    },
  ],
  views: [
    {
      table: "Records",
      name: "Tree",
      type: "list",
      config: { parentColumn: "under" },
    },
    {
      table: "Records",
      name: "Map",
      type: "map",
      config: { placeColumn: "where" },
    },
    {
      table: "Records",
      name: "Open or done",
      type: "grid",
      config: {
        filter: {
          conjunction: "or",
          conditions: [
            { column: "state", op: "is", value: "Open" },
            { column: "done", op: "is", value: true },
          ],
        },
      },
    },
    {
      table: "Records",
      name: "Assigned to me",
      type: "grid",
      config: { filter: when("assignee", "has_any_of", ["me"]) },
    },
    {
      table: "Places",
      name: "By coordinates",
      type: "map",
      config: { latitudeColumn: "lat", longitudeColumn: "lon" },
    },
  ],
  viewSettings: [
    {
      table: "Records",
      view: "Grid",
      patch: {
        description: "Every kind of field, on six rows.",
        sort: [{ column: "title", direction: "asc" }],
        format: [
          {
            filter: when("amount", "gt", 14),
            fields: ["amount"],
            style: { fill: "blue", size: "large" },
          },
        ],
      },
    },
  ],
  roles: { approver: "owner" },
  dashboards: [
    {
      name: "Records",
      description: "Amounts, and the records themselves.",
      widgets: [
        figure(6, "Records", "Records", { column: "title", fn: "count_all" }),
        figure(6, "Time spent", "Records", { column: "spent", fn: "sum" }),
        chart("Amounts by day", "Records", "line", {
          groupBy: "on_day",
          period: "day",
          column: "amount",
          fn: "sum",
        }),
        chart("Mean amount by state", "Records", "bar_horizontal", {
          groupBy: "state",
          column: "amount",
          fn: "avg",
        }),
        rowsOfView("The records", "Records", "Cards"),
      ],
    },
  ],
  automations: (ids) => [
    {
      table: "Records",
      name: "A record is marked done",
      trigger: { type: "button", column: "mark" },
      actions: [
        { type: "update_record", values: { done: "true" } },
        tell(ids, ["owner"], "{{title}} is done."),
      ],
    },
  ],
};

export const OPERATIONS: readonly BaseUses[] = [
  CRM,
  PROJECTS,
  INVENTORY,
  ISSUES,
  EVENTS,
  HIRING,
  EVERY_FIELD,
];
