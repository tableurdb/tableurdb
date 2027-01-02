import { afterEach, describe, expect, it } from "vitest";
import { recordingBus } from "../realtime/recording-bus.test-helpers.js";
import { updateRows } from "../services/rows.js";
import {
  clientSource,
  type ClientSource,
} from "./client-source.test-helpers.js";
import { runWatch, setTableWatch } from "./watch.js";

describe("the watch of a table that TableurDB writes too", () => {
  let source: ClientSource;
  const { bus, published } = recordingBus();
  const check = async () => {
    published.length = 0;
    const next = await runWatch(
      {
        db: source.db,
        bus,
        log: (error) => {
          throw error;
        },
      },
      source.tableId,
    );
    return { next, told: rows() };
  };
  const rows = () =>
    published
      .map(({ message }) => message as { type: string; rowIds: string[] })
      .flatMap(({ type, rowIds }) => (type === "rows" ? rowIds : []))
      .sort();
  const edit = (rowId: string, label: string) =>
    updateRows(
      source.services(),
      source.scope,
      [{ rowId, values: { [source.field("label")]: label } }],
      { source: "web" },
    );
  const watched = async (name: string) => {
    source = await clientSource({
      name,
      table: "stock",
      tables: (role) => [
        `create table stock (id int primary key, other int,
           label text check (label <> 'refused'),
           changed timestamptz not null default clock_timestamp())`,
        `create function touch() returns trigger language plpgsql as $$
           begin
             if current_user = '${role}' then perform pg_advisory_xact_lock(1); end if;
             new.changed = clock_timestamp(); return new;
           end $$`,
        "create trigger touch before update on stock for each row execute function touch()",
        "insert into stock (id, label) values (1, 'a'), (2, 'b'), (3, 'c')",
        `grant select, update on stock to ${role}`,
      ],
      writes: { update: true, insert: false, delete: false },
      kept: ["Note"],
    });
    await setTableWatch(source.deps, source.actor, {
      tableId: source.tableId,
      method: "column",
      column: "changed",
      intervalSeconds: 3_600,
    });
    await check();
  };
  const client = (statement: string) => source.client.query(statement);

  afterEach(() => source.close());

  it("tells a change made after an edit that was refused, or that wrote none of it", async () => {
    await watched("watch_refused");
    await expect(edit("1", "refused")).rejects.toThrow();
    await updateRows(
      source.services(),
      source.scope,
      [{ rowId: "2", values: { [source.kept[0] ?? ""]: "Seen" } }],
      { source: "web" },
    );
    await client("update stock set label = 'theirs'");
    expect(await check()).toEqual({ next: 3_600, told: ["1", "2", "3"] });
    await edit("3", "ours");
    expect((await check()).told).toEqual([]);
  });

  /**
   * Another application changes row 1, which TableurDB then begins to write:
   * that write is known here, and ends once its database lets it go on.
   */
  const underWay = async (label: string) => {
    await client("update stock set label = 'theirs' where id = 1");
    await client("select pg_advisory_lock(1)");
    const ended = edit("1", label).then(
      () => "kept",
      () => "refused",
    );
    await expect
      .poll(async () => {
        const trail = source.db.selectFrom("externalWrites").select("id");
        return (await trail.execute()).length;
      })
      .toBe(1);
    return async () => {
      await client("select pg_advisory_unlock(1)");
      return ended;
    };
  };

  it("tells what it found during a write that is refused, once that ends", async () => {
    await watched("watch_refused_late");
    const end = await underWay("refused");
    expect(await check()).toEqual({ next: 5, told: [] });
    expect(await end()).toBe("refused");
    expect(await check()).toEqual({ next: 3_600, told: ["1"] });
    expect(await check()).toEqual({ next: 3_600, told: [] });
  });

  it("tells what it found during a write that is kept, and not that write", async () => {
    await watched("watch_kept_late");
    const end = await underWay("ours");
    expect(await check()).toEqual({ next: 5, told: [] });
    expect(await end()).toBe("kept");
    expect(await check()).toEqual({ next: 3_600, told: ["1"] });
    expect(await check()).toEqual({ next: 3_600, told: [] });
  });
});
