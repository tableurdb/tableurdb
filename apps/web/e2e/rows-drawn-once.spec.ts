import { expect, test, type Page } from "./journey";
import { signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<Answer = unknown>(
  page: Page,
  path: string,
  data: unknown,
): Promise<Answer> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: Answer } }).result.data;
}

// A row added on top while one goes down puts the others a place further: the
// rows read next begin with the last of those read before it, held twice until
// these are read again.
test("a row read twice as one goes down is drawn once in the end", async ({
  page,
}) => {
  await signUpWithTable(page, "Second Reader");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (const [name, fieldType] of [
    ["rank", "number"],
    ["day", "date"],
  ])
    await send(page, "catalog.addColumn", { tableId, name, fieldType });
  // A timeline opens on today.
  const day = new Date().toISOString().slice(0, 10);
  const row = (rank: number) => ({
    name: `Row ${String(rank)}`,
    rank,
    status: "To do",
    day,
  });
  const add = (ranks: readonly number[]) =>
    send(page, "rows.insertMany", { tableId, rows: ranks.map(row) });
  let last = 250;
  await add(Array.from({ length: last }, (_, at) => last - at));

  // Those read first are read again once they are let go.
  let waited = Promise.resolve();
  let asked = false;
  await page.route("**/trpc/*rows.read*", async (route) => {
    const request = route.request();
    const said = decodeURIComponent(request.url()) + (request.postData() ?? "");
    if (said.includes('"offset":0')) {
      asked = true;
      await waited;
    }
    await route.continue();
  });
  const main = page.getByRole("main");
  const there = page.url().split("/t/")[0] ?? "";
  const drawn = (rank: number) =>
    main.getByText(`Row ${String(rank)}`, { exact: true }).count();
  for (const [viewType, config, width] of [
    ["grid", {}, 1280],
    ["grid", {}, 390],
    ["kanban", { stackColumn: "status" }, 1280],
    ["gallery", {}, 1280],
    ["timeline", { startColumn: "day" }, 1280],
  ] as const)
    await test.step(`${viewType}, ${String(width)} pixels wide`, async () => {
      const { id } = await send<{ id: string }>(page, "catalog.createView", {
        tableId,
        name: `${viewType} ${String(width)}`,
        viewType,
        config: { ...config, sort: [{ column: "rank", direction: "desc" }] },
      });
      await page.setViewportSize({ width, height: 720 });
      await page.goto(`${there}/t/${tableId}/${id}`);
      const first = main.getByText(`Row ${String(last)}`, { exact: true });
      await expect(first.first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      // The last of the hundred read.
      const twice = last - 99;
      let letGo = () => {};
      waited = new Promise<void>((go) => {
        letGo = go;
      });
      asked = false;
      last += 1;
      await add([last]);
      await expect.poll(() => asked).toBe(true);
      await first.first().hover();
      await expect(async () => {
        await page.mouse.wheel(0, 200);
        const times = await drawn(twice);
        expect(times).toBeGreaterThan(0);
        expect(times).toBe(2 * (await drawn(twice + 1)));
      }).toPass({ intervals: [50] });
      // Lines come and go around it meanwhile.
      for (const by of [100, -100, 100, -100]) {
        await page.mouse.wheel(0, by);
        await page.evaluate(
          () => new Promise((next) => requestAnimationFrame(next)),
        );
      }
      letGo();
      await expect
        .poll(async () => (await drawn(twice)) - (await drawn(twice + 1)))
        .toBe(0);
      expect(await drawn(twice)).toBeGreaterThan(0);
    });
});
