/**
 * Control-plane enrichment filters (ADR 0046): resolve matching row ids in
 * PostgreSQL, then constrain the client read. Client SQL must not keep those
 * conditions (they compile against null literals).
 *
 * A condition sets `rowIds`, or `excludeRowIds` when a row with nothing kept
 * answers it (`buildKeptRows`).
 */
import {
  AppError,
  buildKeptRows,
  isFilterGroup,
  MAX_READ_LIMIT,
  type EngineCatalog,
  type EngineColumn,
  type FilterCheck,
  type FilterCondition,
  type FilterGroup,
  type ReadSpec,
} from "@tableurdb/core";
import { runStatement, type Database } from "@tableurdb/db";

function controlPlaneByName(engine: EngineCatalog): Map<string, EngineColumn> {
  return new Map(
    engine.table.columns.flatMap((column) =>
      column.physical?.controlPlane === true ? [[column.name, column]] : [],
    ),
  );
}

/** True when any control-plane leaf sits under an OR group. */
function controlPlaneUnderOr(
  group: FilterGroup,
  isCp: (name: string) => boolean,
  underOr = false,
): boolean {
  for (const node of group.conditions) {
    if (isFilterGroup(node)) {
      if (
        controlPlaneUnderOr(node, isCp, underOr || node.conjunction === "or")
      ) {
        return true;
      }
    } else if (isCp(node.column) && (underOr || group.conjunction === "or")) {
      return true;
    }
  }
  return false;
}

/**
 * Drop control-plane leaves; collect them. Nested empty groups are pruned.
 */
export function stripControlPlaneFilter(
  group: FilterGroup | undefined,
  isCp: (name: string) => boolean,
): { filter: FilterGroup | undefined; removed: FilterCondition[] } {
  const removed: FilterCondition[] = [];
  if (!group) return { filter: undefined, removed };

  const walk = (node: FilterGroup): FilterGroup | undefined => {
    const conditions: FilterGroup["conditions"] = [];
    for (const child of node.conditions) {
      if (isFilterGroup(child)) {
        const inner = walk(child);
        if (inner && inner.conditions.length > 0) conditions.push(inner);
      } else if (isCp(child.column)) {
        removed.push(child);
      } else {
        conditions.push(child);
      }
    }
    if (conditions.length === 0) return undefined;
    return { conjunction: node.conjunction, conditions };
  };

  return { filter: walk(group), removed };
}

/**
 * A view's filter as its client query compiles it: the leaves on fields
 * kept in TableurDB are checked (AND only, as any other field's is), then
 * left out, since a read resolves them apart. Colour rules, evaluated in
 * the browser on the merged rows, only leave them out (`check` false).
 */
export function clientFilter(
  engine: EngineCatalog,
  filter: FilterGroup | undefined,
  { check, me }: { check?: FilterCheck | false; me?: string | undefined } = {},
): FilterGroup | undefined {
  const byName = controlPlaneByName(engine);
  if (byName.size === 0 || !filter) return filter;
  const isCp = (name: string) => byName.has(name);
  if (check !== false && controlPlaneUnderOr(filter, isCp)) {
    throw new AppError("control_plane_filter");
  }
  const { filter: rest, removed } = stripControlPlaneFilter(filter, isCp);
  if (check !== false) {
    for (const condition of removed) {
      const column = byName.get(condition.column);
      if (!column) continue;
      buildKeptRows({
        tableId: engine.table.id,
        column,
        condition,
        limit: 1,
        check,
        me,
        weekStart: engine.weekStart,
      });
    }
  }
  return rest;
}

export function intersectRowIds(
  existing: readonly string[] | undefined,
  resolved: readonly string[],
): string[] {
  if (!existing) return [...resolved];
  const want = new Set(resolved);
  return existing.filter((id) => want.has(id));
}

export function unionRowIds(
  existing: readonly string[],
  extra: readonly string[],
): string[] {
  const out = new Set(existing);
  for (const id of extra) out.add(id);
  return [...out];
}

/**
 * Of these rows, those a rule keeps: where the reader sees a field their
 * rules show on some rows only (ADR 0144). Read from the client, whose
 * columns the rule may name.
 */
export type ShownAmong = (
  rule: FilterGroup,
  rowIds: readonly string[],
) => Promise<readonly string[]>;

/**
 * Rewrite a live external read so control-plane filters become `rowIds`
 * and/or `excludeRowIds`. Returns null when the resolved key set is empty.
 * A kept field reads as the reader's rules leave it: empty where they hide
 * it, as a field of the client's own does.
 */
export async function applyControlPlaneReadSpec(
  db: Database,
  engine: EngineCatalog,
  spec: ReadSpec,
  shownAmong: ShownAmong,
): Promise<ReadSpec | null> {
  const byName = controlPlaneByName(engine);
  if (byName.size === 0 || !spec.filter) return spec;

  const isCp = (name: string) => byName.has(name);
  if (controlPlaneUnderOr(spec.filter, isCp)) {
    throw new AppError("control_plane_filter");
  }

  const { filter, removed } = stripControlPlaneFilter(spec.filter, isCp);
  if (removed.length === 0) return spec;

  let include: string[] | undefined;
  let exclude: string[] = [...(spec.excludeRowIds ?? [])];

  const tableId = engine.table.id;
  for (const condition of removed) {
    const column = byName.get(condition.column);
    if (!column) continue;
    const asked = buildKeptRows({
      tableId,
      column,
      condition,
      rowIds: spec.rowIds,
      limit: MAX_READ_LIMIT + 1,
      timeZone: spec.timeZone,
      me: spec.me,
      weekStart: engine.weekStart,
      check: spec.filterCheck,
    });
    if (!asked) continue;
    const { leavesOut, ...statement } = asked;
    // Hidden from the reader, it is empty on every row: each answers as a
    // row with nothing kept, all of them or none.
    if (engine.access?.hidden(tableId, column.name)) {
      if (leavesOut) continue;
      return null;
    }
    const rows = await runStatement<{ row_id: string }>(db, statement);
    if (rows.length > MAX_READ_LIMIT) {
      throw new AppError("control_plane_filter_broad");
    }
    let found = rows.map((row) => row.row_id);
    // Shown on some rows only: on the others it is empty too, so what it
    // keeps chooses (or leaves out) only the rows where the reader sees it.
    const shown = engine.access?.shownOn?.(tableId, column.name);
    if (shown && found.length > 0) {
      found = [...(await shownAmong(shown, found))];
    }
    if (leavesOut) {
      exclude = unionRowIds(exclude, found);
      if (exclude.length > MAX_READ_LIMIT) {
        throw new AppError("control_plane_filter_broad");
      }
      continue;
    }
    include = include === undefined ? found : intersectRowIds(include, found);
    if (include.length === 0) return null;
  }

  const excluded = new Set(exclude);
  if (include !== undefined) {
    const kept = include.filter((id) => !excluded.has(id));
    const final = intersectRowIds(spec.rowIds, kept);
    if (final.length === 0) return null;
    if (final.length > MAX_READ_LIMIT) {
      throw new AppError("control_plane_filter_broad");
    }
    const next: ReadSpec = { ...spec, rowIds: final };
    delete next.excludeRowIds;
    if (filter) next.filter = filter;
    else delete next.filter;
    return next;
  }

  if (spec.rowIds) {
    const final = spec.rowIds.filter((id) => !excluded.has(id));
    if (final.length === 0) return null;
    const next: ReadSpec = { ...spec, rowIds: final };
    delete next.excludeRowIds;
    if (filter) next.filter = filter;
    else delete next.filter;
    return next;
  }

  const next: ReadSpec = { ...spec };
  if (exclude.length > 0) next.excludeRowIds = exclude;
  else delete next.excludeRowIds;
  if (filter) next.filter = filter;
  else delete next.filter;
  return next;
}
