/**
 * Settings put back from their history, under the names options have now
 * (ADR 0313): each renaming made since is followed in them as it was in
 * those in place, which their filters may narrow for other people.
 */
import {
  automationOptionsRenamed,
  type AutomationParts,
  type ColumnConfig,
  filterOptionsRenamed,
  type FilterGroup,
  formulaOptionsRenamed,
  renamedOptions,
  type RenamedOptions,
  type ViewConfig,
  viewOptionsRenamed,
} from "@tableurdb/core";
import type { Database } from "@tableurdb/db";
import { renamesOfBase } from "./option-renames.js";
import {
  type FieldPlace,
  fieldsShowing,
  filtersReadBeside,
} from "./schema-ops.js";

/** One renaming: the fields that show its options, and what these became. */
type Renaming = { fields: FieldPlace[]; renamed: RenamedOptions };

/** What the settings of a base said, each read back at an event of theirs. */
export class EarlierSettings {
  private constructor(
    private readonly db: Database,
    private readonly since: readonly Renaming[],
  ) {}

  static async at(
    db: Database,
    baseId: string,
    eventId: string,
  ): Promise<EarlierSettings> {
    const since: Renaming[] = [];
    const shown = new Map<string, FieldPlace[]>();
    for (const made of await renamesOfBase(db, baseId, eventId)) {
      // Who puts a setting back may not write every row: where it cannot be
      // followed, it keeps no row it did not keep.
      const renamed = renamedOptions(
        made.before,
        made.after,
        made.renames,
        false,
      );
      if (!renamed) continue;
      const key = `${made.field.tableId} ${made.field.name}`;
      const fields = shown.get(key) ?? (await fieldsShowing(db, made.field));
      shown.set(key, fields);
      since.push({ fields, renamed });
    }
    return new EarlierSettings(db, since);
  }

  /** `said` once each renaming is followed in a setting over a table's rows. */
  private follow<Said>(
    tableId: string,
    said: Said,
    change: (said: Said, field: string, renamed: RenamedOptions) => Said,
  ): Said {
    return this.since.reduce(
      (now, { fields, renamed }) =>
        fields
          .filter((field) => field.tableId === tableId)
          .reduce((next, { name }) => change(next, name, renamed), now),
      said,
    );
  }

  view(tableId: string, config: ViewConfig): ViewConfig {
    return this.follow(tableId, config, viewOptionsRenamed);
  }

  rowFilter(tableId: string, filter: FilterGroup): FilterGroup {
    return this.follow(tableId, filter, filterOptionsRenamed);
  }

  /**
   * A field's settings: what its formula compares and its button waits for
   * are of its own table, the rows a link offers or a count keeps of the
   * one it leads to.
   */
  field(
    tableId: string,
    linkedId: string | undefined,
    config: ColumnConfig,
  ): ColumnConfig {
    const { expr, button, filter, selectFrom } = config;
    const linked = (group: FilterGroup) =>
      linkedId === undefined ? group : this.rowFilter(linkedId, group);
    return {
      ...config,
      ...(expr
        ? { expr: this.follow(tableId, expr, formulaOptionsRenamed) }
        : {}),
      ...(button?.when
        ? { button: { ...button, when: this.rowFilter(tableId, button.when) } }
        : {}),
      ...(filter ? { filter: linked(filter) } : {}),
      ...(selectFrom && "filter" in selectFrom
        ? { selectFrom: { filter: linked(selectFrom.filter) } }
        : {}),
    };
  }

  async automation(
    parts: AutomationParts,
  ): Promise<Pick<AutomationParts, "trigger" | "actions">> {
    let now = parts;
    for (const { fields, renamed } of this.since) {
      const [first] = fields;
      if (!first) continue;
      const boards = await filtersReadBeside(this.db, first.tableId, fields);
      for (const { tableId, name } of fields) {
        const next = automationOptionsRenamed(
          now,
          tableId,
          name,
          renamed,
          boards,
        );
        if (next) now = { ...now, ...next };
      }
    }
    return now;
  }
}
