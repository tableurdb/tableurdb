/**
 * A public link opened as its creator: what it shows, what it may write,
 * under the creator's role and their field and row rules. Its tRPC
 * procedures and its form's file uploads open it the same way.
 */
import { settingsToRead } from "./views.js";
import {
  mustBeAnswered,
  AppError,
  type Binding,
  effectiveTableRole,
  type EngineCatalog,
  formFields,
  type FormItem,
  formWindow,
  inViewOrder,
  isFormSection,
  LINK_PERMISSIONS,
  normalizeViewConfig,
  fieldsHolding,
  roleGrants,
  roleFor,
  type ViewConfig,
  withRequiredFormFields,
  takingOut,
} from "@tableurdb/core";
import { granted } from "../access/declaration.js";
import type { Database, ViewRow } from "@tableurdb/db";
import { reachOf } from "../auth/access.js";
import { readerEngine, type Reader } from "./acl.js";
import type { CatalogRows } from "./engine.js";
import { ERASED_USER_ID } from "./erasure.js";
import { rowToCorrect } from "./form-corrections.js";
import { askableLinks } from "./form-links.js";
import {
  type FormStanding,
  formStanding,
  type FormTaken,
} from "./form-places.js";
import { type RowToComplete, rowToComplete } from "./row-completion.js";
import { liveTable } from "./live.js";
import { writeColumns } from "./rows.js";
import { type LinkDoor, resolveBaseShare, resolveShare } from "./sharing.js";

/** The fields a link shows, in the order its view, or its form, has them. */
function visibleFields(
  config: ViewConfig,
  viewType: string,
  names: readonly string[],
  primary: string | undefined,
): string[] {
  if (viewType === "form") {
    const fields = config.form?.fields;
    if (fields && fields.length > 0) {
      return formFields(fields)
        .filter((field) => !field.hidden && names.includes(field.column))
        .map((field) => field.column);
    }
    return [...names];
  }
  const hidden = new Set(config.hiddenFields ?? []);
  return inViewOrder(
    names.map((name) => ({ name })),
    config.fieldOrder,
    primary,
  ).flatMap(({ name }) => (hidden.has(name) ? [] : [name]));
}

/** A form's own fields, those its table requires marked so and none added. */
function markedRequired(
  fields: readonly FormItem[] | undefined,
  names: readonly string[],
  required: readonly string[],
): FormItem[] {
  const listed: readonly FormItem[] = fields?.length
    ? fields
    : names.map((column) => ({ column }));
  return listed.map((field) =>
    !isFormSection(field) && required.includes(field.column)
      ? { ...field, required: true }
      : field,
  );
}

/**
 * The fields a link may give of a table its creator reads: those they see,
 * but for the fields that hold people. Whoever opens a link is a stranger,
 * told neither who works here nor an account's id.
 */
export function givenFields(engine: EngineCatalog): string[] {
  const people = fieldsHolding(engine, "people");
  return engine.table.columns
    .filter(
      (column) =>
        !people.has(column.name) &&
        !engine.access?.hidden(engine.table.id, column.name),
    )
    .map((column) => column.name);
}

/**
 * A view as a link opens it for `engine`'s reader: its settings, and the
 * fields it shows, or its form asks. A field that is not among `known` is
 * left out: it came to the table after the link was made, and nobody said
 * that the link shows it (ADR 0245). A form that names its fields, and the
 * table that requires one, say it. `null` knows them all.
 */
function linkedView(
  { engine, rows }: { engine: EngineCatalog; rows: CatalogRows },
  view: Pick<ViewRow, "config" | "viewType">,
  known: ReadonlySet<string> | null,
  bindings: readonly Binding[],
  /** Whether its form completes a row, rather than add one. */
  completes = false,
): { config: ViewConfig; unreadable: boolean; fields: string[] } {
  const form = view.viewType === "form";
  const normalized = normalizeViewConfig(view.config, view.viewType);
  const own = rows.columns.filter(
    (column) => column.tableId === engine.table.id,
  );
  // A field the table requires is on every form, required, unconditioned,
  // unless it takes a value by itself.
  const required = own.filter(mustBeAnswered).map((column) => column.name);
  const listed = (normalized.form?.fields?.length ?? 0) > 0;
  const unknown = new Set(
    own
      .filter(
        (column) =>
          known !== null &&
          !known.has(column.id) &&
          !(form && (listed || (!completes && mustBeAnswered(column)))),
      )
      .map((column) => column.name),
  );
  // A form asks what an answer can give, and what its creator may write:
  // a formula or a field they only read is no question, and was drawn as a
  // label with nothing under it. A link tells the names of other rows: it is
  // asked where the form says so, never because its table requires it.
  const chosen = new Set(
    formFields(normalized.form?.fields).flatMap(({ column, hidden }) =>
      hidden ? [] : [column],
    ),
  );
  const links = form
    ? [...askableLinks({ engine, rows }, bindings)].filter((name) =>
        chosen.has(name),
      )
    : [];
  const taken = new Set([
    ...writeColumns(engine)
      .filter(
        (column) => !engine.access?.readOnly(engine.table.id, column.name),
      )
      .map((column) => column.name),
    ...links,
  ]);
  const names = givenFields(engine).filter(
    (name) => !unknown.has(name) && (!form || taken.has(name)),
  );
  // A view's settings read as on its page: an order or a field set on a
  // field in the trash is left out, its filter kept whole.
  const config = !form
    ? settingsToRead(engine, normalized)
    : required.length > 0
      ? {
          ...normalized,
          form: {
            ...normalized.form,
            // A row that is there holds what its table requires: asking for
            // it would show a stranger what the form's author did not.
            fields: completes
              ? markedRequired(normalized.form?.fields, names, required)
              : withRequiredFormFields(
                  normalized.form?.fields,
                  names,
                  required,
                ),
          },
        }
      : normalized;
  return {
    config,
    unreadable:
      normalized.unreadable?.[form ? "form" : "hiddenFields"] !== undefined,
    fields: visibleFields(
      config,
      view.viewType,
      names,
      engine.table.primaryColumn,
    ),
  };
}

/**
 * What a view's links would show besides, were they to know every field of
 * its table: for each link, by the fields it knows, those `reader` sees that
 * wait to be shown. For links that have a row completed, they are among those
 * `asked` of that row (`rowByForm`).
 */
export async function fieldsWaiting(
  db: Database,
  reader: Reader,
  view: Pick<ViewRow, "tableId" | "config" | "viewType">,
  asked?: readonly string[],
): Promise<(known: readonly string[]) => { id: string; label: string }[]> {
  const loaded = await readerEngine(db, view.tableId, {
    ...reader,
    bindings:
      view.viewType === "form" ? reader.bindings : takingOut(reader.bindings),
  });
  const shownTo = (known: ReadonlySet<string> | null) =>
    linkedView(loaded, view, known, reader.bindings, asked !== undefined)
      .fields;
  const every = shownTo(null).filter((name) => asked?.includes(name) ?? true);
  const columns = new Map(
    loaded.rows.columns
      .filter((column) => column.tableId === loaded.engine.table.id)
      .map((column) => [column.name, column]),
  );
  return (known) => {
    const shown = new Set(shownTo(new Set(known)));
    return every.flatMap((name) => {
      const column = columns.get(name);
      return column && !shown.has(name)
        ? [{ id: column.id, label: column.label }]
        : [];
    });
  };
}

/**
 * What a link to a row would have its form ask of that row, made by `reader`
 * now: undefined where the row is not there for them, or not theirs to
 * change and to let out.
 */
export async function rowByForm(
  db: Database,
  reader: Reader,
  view: Pick<ViewRow, "tableId" | "config" | "viewType">,
  rowId: string,
): Promise<
  (RowToComplete & { key: readonly string[] | undefined }) | undefined
> {
  const loaded = await readerEngine(db, view.tableId, reader);
  const reading = await readerEngine(db, view.tableId, {
    ...reader,
    bindings: takingOut(reader.bindings),
  });
  const opened = await rowToComplete(db, {
    engine: loaded.engine,
    reading: reading.engine,
    rowId,
    fields: linkedView(loaded, view, null, reader.bindings, true).fields,
  });
  return opened && { ...opened, key: loaded.engine.table.external?.key };
}

/**
 * Opens a link. With `answer`, the key its page sent an answer under, a form's
 * link opens on the row that answer made, for it to be corrected (ADR 0308).
 */
export async function openShare(
  deps: { db: Database } & LinkDoor,
  input: {
    token: string;
    password?: string;
    access?: string;
    answer?: string;
  },
  permission: "rows.read" | "rows.write",
) {
  const resolved = await resolveShare(deps.db, deps, input);
  // A link acts as its creator, as they are now: it stops while they may
  // no longer make it (a view's shows rows, an export), and comes back
  // if they may again.
  const { bindings } = await reachOf(deps.db, {
    author: resolved.share.createdBy,
  });
  const role = effectiveTableRole(
    bindings,
    resolved.table.id,
    resolved.table.baseId,
  );
  const form = resolved.view.viewType === "form";
  const { recordId } = resolved.share;
  // A row is completed by a form: no other view takes an answer.
  if (recordId !== null && !form) throw new AppError("unknown_share");
  // Of a row's own link there is no answer but that row. Nothing is told of
  // one before the link's password.
  const answer =
    form && recordId === null && !resolved.locked ? input.answer : undefined;
  const kind = recordId !== null ? "row" : form ? "form" : "view";
  if (
    !granted(role, permission) ||
    !LINK_PERMISSIONS[kind].every((asked) => granted(role, asked))
  ) {
    throw new AppError("unknown_share");
  }
  // A share shows what its creator may take out, under their field and
  // row rules; a form's shows no row.
  const loaded = await readerEngine(deps.db, resolved.table.id, {
    userId: resolved.share.createdBy,
    bindings: form ? bindings : takingOut(bindings),
  });
  const engine = loaded.engine;
  const { config, unreadable, fields } = linkedView(
    loaded,
    resolved.view,
    new Set(resolved.share.knownFields),
    bindings,
    recordId !== null || answer !== undefined,
  );
  // What fields a link shows, or a form takes, is never guessed: settings
  // that say it and no longer read close the link until they are set again.
  if (unreadable) throw new AppError("invalid_view");
  const maker = { userId: resolved.share.createdBy, bindings };
  if (
    answer !== undefined &&
    !LINK_PERMISSIONS.row.every((asked) => granted(role, asked))
  ) {
    throw new AppError("answer_settled");
  }
  const rowId =
    answer === undefined
      ? recordId
      : await rowToCorrect(
          deps.db,
          {
            shareId: resolved.share.id,
            actorId: resolved.visitor?.id ?? maker.userId,
            config,
            table: engine.table,
          },
          answer,
        );
  // The row as it is now, once the link's password is given: what it holds
  // leaves the base, so that its maker must be able to take it out.
  const completes =
    rowId === null || resolved.locked
      ? null
      : await rowToComplete(deps.db, {
          engine,
          reading: await readerEngine(deps.db, resolved.table.id, {
            userId: maker.userId,
            bindings: takingOut(bindings),
          }).then((read) => read.engine),
          rowId,
          fields,
        });
  if (completes === undefined) {
    throw new AppError(
      answer === undefined ? "unknown_share" : "answer_settled",
    );
  }
  return {
    ...resolved,
    engine,
    rows: loaded.rows,
    config,
    // What is asked of a row is what may still be changed there.
    fields: completes ? completes.fields : fields,
    /** The row this link completes or corrects, or null where it adds one. */
    completes: completes?.row ?? null,
    /** Whether its form takes an answer now, by the server's clock. */
    standing: await standingOf(deps.db, {
      viewId: resolved.view.id,
      table: engine.table,
      form: config.form,
      personId: resolved.visitor?.id ?? null,
      adds: form && rowId === null && !resolved.locked,
    }),
    maker,
  };
}

/** One that completes a row adds none: its form's places are not asked. */
function standingOf(
  db: Database,
  { adds, ...taken }: FormTaken & { adds: boolean },
): Promise<FormStanding> {
  return adds
    ? formStanding(db, taken)
    : Promise.resolve(formWindow(taken.form));
}

export type OpenedShare = Awaited<ReturnType<typeof openShare>>;

/** A form as an answer to it is checked: a link's, or one being tried. */
export type AnsweredForm = Pick<
  OpenedShare,
  | "engine"
  | "rows"
  | "table"
  | "config"
  | "fields"
  | "maker"
  | "visitor"
  | "completes"
>;

/**
 * A form as a link that `reader` made now would open it, for them to try it:
 * its settings are those of their screen, kept yet or not. `standing` is what
 * the link would say, and holds back no trial.
 */
export async function formToTry(
  db: Database,
  reader: Reader,
  { view, table }: Pick<OpenedShare, "view" | "table">,
  form: ViewConfig["form"],
): Promise<AnsweredForm & { standing: FormStanding }> {
  const { engine, rows } = await readerEngine(db, table.id, reader);
  const { config, unreadable, fields } = linkedView(
    { engine, rows },
    { viewType: view.viewType, config: { ...view.config, form } },
    null,
    reader.bindings,
  );
  if (unreadable) throw new AppError("invalid_view");
  return {
    engine,
    rows,
    table,
    config,
    fields,
    maker: { userId: reader.userId, bindings: [...reader.bindings] },
    // Its link asks who answers: the row is one that someone else wrote, and
    // not whoever sets the form, whose rules it may then escape.
    visitor: config.form?.oncePerPerson
      ? { id: ERASED_USER_ID, displayName: "" }
      : null,
    completes: null,
    standing: await formStanding(db, {
      viewId: view.id,
      table: engine.table,
      form: config.form,
      personId: null,
    }),
  };
}

/**
 * Whether a file may be sent to `field` through this link: a form of a
 * table TableurDB stores, open and within the time it takes answers,
 * showing that attachment field, which its creator may write.
 */
export function acceptsFormFile(opened: OpenedShare, field: string): boolean {
  if (
    opened.locked ||
    opened.view.viewType !== "form" ||
    opened.table.storage === "external" ||
    !opened.fields.includes(field) ||
    // A form that takes no answers now takes no file either.
    opened.standing !== "open"
  ) {
    return false;
  }
  const column = writeColumns(opened.engine).find(
    (item) => item.name === field,
  );
  return (
    column?.fieldType === "attachment" &&
    !opened.engine.access?.readOnly(opened.engine.table.id, field)
  );
}

/**
 * A link to a whole base, opened as its creator (ROADMAP row 93): it
 * stops when they no longer read the base. `tables` are the base's own
 * tables they may read, in the sidebar's order; `read` gives one of them
 * as they read it, under their field and row rules, and the fields they
 * see of it.
 */
export async function openBaseShare(
  deps: { db: Database } & LinkDoor,
  input: { token: string; password?: string; access?: string },
) {
  const resolved = await resolveBaseShare(deps.db, deps, input);
  const reader = {
    userId: resolved.share.createdBy,
    bindings: (await reachOf(deps.db, { author: resolved.share.createdBy }))
      .bindings,
  };
  const held = roleFor(reader.bindings, "base", resolved.base.id);
  if (
    !granted(held, "rows.read") ||
    !LINK_PERMISSIONS.base.every((asked) => granted(held, asked))
  ) {
    throw new AppError("unknown_share");
  }
  const tables = (
    await deps.db
      .selectFrom("dataTables")
      .select(["id", "name", "baseId"])
      .where("baseId", "=", resolved.base.id)
      .where("storage", "=", "native")
      .where(liveTable())
      .orderBy("position", "asc")
      .orderBy("createdAt", "asc")
      .execute()
  ).filter((table) =>
    roleGrants(
      effectiveTableRole(reader.bindings, table.id, table.baseId),
      "rows.read",
    ),
  );
  const read = async (tableId: string) => {
    if (!tables.some((table) => table.id === tableId)) {
      throw new AppError("unknown_share");
    }
    const loaded = await readerEngine(deps.db, tableId, reader);
    const engine = loaded.engine;
    return { engine, rows: loaded.rows, fields: givenFields(engine) };
  };
  return { ...resolved, tables, read };
}
