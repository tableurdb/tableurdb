/**
 * Makes the links by which a row is completed through a form of its table
 * (ADR 0266): by hand from the row's panel, or by an automation for the row
 * it is about (ADR 0267).
 */
import {
  AppError,
  effectiveTableRole,
  LINK_PERMISSIONS,
  normalizeViewConfig,
  viewAllowance,
} from "@tableurdb/core";
import type { Database, ViewRow } from "@tableurdb/db";
import { granted } from "../access/declaration.js";
import type { Reader } from "../data/acl.js";
import { liveTable } from "../data/live.js";
import { rowByForm } from "../data/open-share.js";
import { createShare, type LinkMade } from "../data/sharing.js";
import { loadView, opensView } from "../data/views.js";

/** A link asked for: the row, by its table, and the form that completes it. */
export type RowLinkAsked = { tableId: string; rowId: string; viewId: string };

/** A form, and the base its table is in. */
type FormOpened = { view: ViewRow; baseId: string };

/**
 * A shared form of `tableId`, which `maker` opens: no other view takes an
 * answer from outside. One left out of the views they are kept to (ADR
 * 0211) answers as one that is not there.
 */
export async function formOf(
  db: Database,
  maker: Reader,
  asked: Pick<RowLinkAsked, "tableId" | "viewId">,
): Promise<FormOpened> {
  const view = await loadView(db, asked.viewId);
  const table = await db
    .selectFrom("dataTables")
    .select("baseId")
    .where("id", "=", view.tableId)
    .where(liveTable())
    .executeTakeFirst();
  if (
    !table ||
    !opensView(
      view,
      maker.userId,
      viewAllowance(maker.bindings, view.tableId, table.baseId),
    )
  ) {
    throw new AppError("unknown_view");
  }
  if (
    view.tableId !== asked.tableId ||
    view.ownerId ||
    view.viewType !== "form"
  ) {
    throw new AppError("invalid_view");
  }
  return { view, baseId: table.baseId };
}

/**
 * The form an automation makes its links by, one whose fields are chosen. A
 * form that asks every field would ask the next one added to the table too,
 * in each link made after it, and nobody said that it leaves (ADR 0267).
 */
export async function chosenFormOf(
  db: Database,
  maker: Reader,
  asked: Pick<RowLinkAsked, "tableId" | "viewId">,
): Promise<ViewRow> {
  const { view } = await formOf(db, maker, asked);
  const { form } = normalizeViewConfig(view.config, view.viewType);
  if (!form?.fields?.length) throw new AppError("form_asks_all", view.name);
  return view;
}

/**
 * The row a link would open and its form, for whoever makes it as they are
 * now: refused when they may not write, publish and export that row, or when
 * the form would ask nothing of it.
 */
export async function assertRowLink(
  db: Database,
  maker: Reader,
  asked: RowLinkAsked,
): Promise<{
  view: ViewRow;
  rowId: string;
  key: readonly string[] | undefined;
}> {
  const { view, baseId } = await formOf(db, maker, asked);
  const role = effectiveTableRole(maker.bindings, view.tableId, baseId);
  if (
    !role ||
    !LINK_PERMISSIONS.row.every((permission) => granted(role, permission))
  ) {
    throw new AppError("access_denied");
  }
  const opened = await rowByForm(db, maker, view, asked.rowId);
  if (!opened) throw new AppError("no_row");
  // A form that would ask nothing of it is told now, to its maker.
  if (opened.fields.length === 0) throw new AppError("row_locked");
  return { view, rowId: opened.row.id, key: opened.key };
}

/** Makes one, and gives its token this once. */
export async function makeRowLink(
  db: Database,
  maker: Reader,
  asked: RowLinkAsked & Omit<LinkMade, "createdBy">,
): Promise<{ id: string; token: string }> {
  const { tableId, rowId: _asked, viewId, ...made } = asked;
  const { rowId, key } = await assertRowLink(db, maker, {
    tableId,
    viewId,
    rowId: _asked,
  });
  return createShare(db, {
    ...made,
    viewId,
    recordId: rowId,
    key,
    createdBy: maker.userId,
    allowCopy: false,
  });
}
