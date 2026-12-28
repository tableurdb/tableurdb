import pg from "pg";
import { expect, test } from "./journey";
import { clusterUrl, signUpWithTable } from "./setup.ts";

/**
 * The table is held by another session, as a long statement would hold its
 * readers: each read of it waits in the database until it is given up.
 */
test("a search changed or left stops in the database", async ({ page }) => {
  await signUpWithTable(page, "Reader");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: { tableId, rows: [{ name: "Alpha" }, { name: "Bravo" }] },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await expect(page.getByRole("gridcell", { name: "Bravo" })).toBeVisible();
  const holder = new pg.Client({ connectionString: clusterUrl() });
  const watcher = new pg.Client({ connectionString: clusterUrl() });
  await Promise.all([holder.connect(), watcher.connect()]);
  try {
    const { rows } = await watcher.query<{ physical_name: string }>(
      "select physical_name from data_tables where id = $1",
      [tableId],
    );
    const table = `"${rows[0]?.physical_name ?? ""}"`;
    /** The reads of this table that wait in the database. */
    const waiting = async (what = "") => {
      const { rowCount } = await watcher.query(
        `select 1 from pg_locks l join pg_stat_activity a using (pid)
          where l.relation = $1::regclass and not l.granted
            and position($2 in a.query) > 0`,
        [table, what],
      );
      return rowCount;
    };
    /**
     * Those that search. The home page reads the table too, to say when it
     * was last changed: that one waits for as long as the page is open.
     */
    const searching = () => waiting(" ilike ");
    await holder.query(`begin; lock table ${table} in access exclusive mode`);
    const search = page.getByLabel("Search this view");
    await search.fill("alpha");
    await expect.poll(searching).toBeGreaterThan(0);
    const one = await searching();
    for (const text of ["alph", "alp", "al"]) {
      const asked = page.waitForRequest(
        (request) =>
          request.url().includes("rows.read") &&
          decodeURIComponent(request.url()).includes(`"search":"${text}"`),
      );
      await search.fill(text);
      await asked;
    }
    // Each search took the place of the one before it, there too.
    await expect.poll(searching).toBe(one);
    await page.goto("/");
    await expect.poll(searching).toBe(0);
    await expect.poll(() => waiting()).toBeGreaterThan(0);
    await page.goBack();
    await expect.poll(() => waiting()).toBeGreaterThan(0);
    await holder.query("rollback");
    await expect(page.getByRole("gridcell", { name: "Alpha" })).toBeVisible();
  } finally {
    await Promise.all([holder.end(), watcher.end()]);
  }
});
