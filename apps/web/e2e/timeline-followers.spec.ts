import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
async function send<T>(page: Page, path: string, data: unknown): Promise<T> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { result: { data: T } }).result.data;
}

const day = (at: number) => `2026-11-${String(at).padStart(2, "0")}`;

/** A timeline of works, each coming after the one before it. */
async function openWorks(
  page: Page,
  person: string,
  works: {
    rows: ReadonlyArray<Readonly<Record<string, string>>>;
    /** What `due` is worked out from; typed without it. */
    formula?: string;
    config?: Readonly<Record<string, unknown>>;
  },
) {
  await signUpWithTable(page, person);
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  for (const name of ["start", "due"])
    await send(page, "catalog.addColumn", {
      tableId,
      name,
      label: name,
      ...(name === "due" && works.formula
        ? { fieldType: "formula", formulaSource: works.formula }
        : { fieldType: "date" }),
    });
  await send(page, "catalog.addRelation", {
    tableId,
    name: "after",
    label: "After",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const { ids } = await send<{ ids: string[] }>(page, "rows.insertMany", {
    tableId,
    rows: works.rows,
  });
  for (const [at, rowId] of ids.entries()) {
    if (at > 0)
      await send(page, "rows.setLinks", {
        tableId,
        rowId,
        column: "after",
        targetIds: [ids[at - 1]],
      });
  }
  await send(page, "catalog.createView", {
    tableId,
    name: "Works",
    viewType: "timeline",
    config: {
      startColumn: "start",
      endColumn: "due",
      dependencyColumn: "after",
      ...works.config,
    },
  });
  await page.clock.setFixedTime(new Date("2026-11-19T10:00:00"));
  await page.reload();
  await page.getByRole("link", { name: "Works", exact: true }).click();
  return {
    /** The days of each row, as the server has them. */
    days: async () => {
      const input = encodeURIComponent(JSON.stringify({ tableId }));
      const read = await page.request.get(`/trpc/rows.read?input=${input}`);
      const { rows } = (
        (await read.json()) as {
          result: { data: { rows: Array<Record<string, string>> } };
        }
      ).result.data;
      return rows
        .map(
          ({ name, start, due }) =>
            `${String(name)} ${String(start?.slice(8, 10))}-${String(due?.slice(8, 10))}`,
        )
        .sort();
    },
    /** Carries the bar of the first, three days long, by as many days. */
    drop: async (by: number) => {
      const bar = page.getByRole("button", { name: "Design", exact: true });
      const box = await bar.last().boundingBox();
      if (!box) throw new Error("no bar");
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + (by * box.width) / 3, y, { steps: 8 });
      await page.mouse.up();
    },
    accept: page.getByRole("button", { name: "Move after it" }),
    undo: page.getByRole("button", { name: "Undo", exact: true }),
  };
}

// The delivery slips, and the work with it: what comes after a bar dropped
// later is offered to be moved too, and only then.
test("what comes after a bar is moved after it when it is asked", async ({
  page,
}) => {
  const { days, drop, accept, undo } = await openWorks(page, "Plan Shifter", {
    rows: (
      [
        ["Design", 9, 11],
        ["Build", 12, 13],
        ["Paint", 16, 17],
        ["Ship", 18, 18],
        ["Party", 27, 27],
      ] as const
    ).map(([name, from, to]) => ({ name, start: day(from), due: day(to) })),
    config: {
      // One that the view leaves out comes after the others all the same.
      filter: {
        conjunction: "and",
        conditions: [{ column: "name", op: "is_not", value: "Ship" }],
      },
    },
  });
  const offer = page.getByText(
    "3 rows to move after “Design”, which ends later now",
  );
  const early = page.getByRole("button", {
    name: "Build, comes after Design, starts before Design ends",
  });
  const before = [
    "Build 12-13",
    "Design 09-11",
    "Paint 16-17",
    "Party 27-27",
    "Ship 18-18",
  ];

  // Dropped later, it is the only one that moved until it is asked.
  await drop(4);
  await expect(offer).toBeVisible();
  await expect(page.getByText("Build, Paint, Ship")).toBeVisible();
  await expect(early).toBeVisible();
  const dropped = before.with(1, "Design 13-15");
  expect(await days()).toEqual(dropped);
  expect(await accessibilityViolations(page)).toEqual([]);
  await accept.click();
  await expect(early).toHaveCount(0);
  await expect
    .poll(days)
    .toEqual([
      "Build 16-17",
      "Design 13-15",
      "Paint 18-19",
      "Party 27-27",
      "Ship 20-20",
    ]);
  await expect(offer).toBeHidden();

  // One step takes them all back, the one the view does not show too.
  await undo.click();
  await expect.poll(days).toEqual(dropped);
  await expect(early).toBeVisible();
  await undo.click();
  await expect.poll(days).toEqual(before);

  // The drop undone meanwhile, nothing is too soon: nothing moves.
  await drop(4);
  await expect(offer).toBeVisible();
  await expect.poll(days).toEqual(dropped);
  await undo.click();
  await expect.poll(days).toEqual(before);
  await accept.click();
  await expect(offer).toBeHidden();
  await expect(early).toHaveCount(0);

  // Dropped sooner, it asks nothing.
  await drop(-2);
  await expect.poll(days).toEqual(before.with(1, "Design 07-09"));
  await expect(accept).toHaveCount(0);

  // Dropped again before it is answered, it asks once more and once only.
  const one = page.getByText(
    "1 row to move after “Design”, which ends later now",
  );
  await drop(4);
  await expect(one).toBeVisible();
  await expect.poll(days).toEqual(before.with(1, "Design 11-13"));
  await drop(2);
  await expect(offer).toBeVisible();
  await expect(one).toHaveCount(0);
  // Longer than the first takes to go away.
  await page.waitForTimeout(600);
  await expect(accept).toHaveCount(1);
  await expect(offer).toBeVisible();

  // The offer goes with the view, and not once its time is up: from another,
  // nothing would undo it.
  const soon = { timeout: 3_000 };
  await page.goBack();
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(accept).toHaveCount(0, soon);

  // So does that of a drop which is still being saved as the view is left.
  await page.goForward();
  await expect(early).toBeVisible();
  let letGo = () => {};
  const held = new Promise<void>((done) => (letGo = done));
  await page.route(/\/trpc\/[^?]*rows\.updateMany/, async (route) => {
    await held;
    await route.continue();
  });
  const saved = page.waitForResponse(/rows\.updateMany/);
  await drop(1);
  await page.goBack();
  await expect(page.getByRole("grid")).toBeVisible();
  letGo();
  await saved;
  // Longer than what comes after it takes to be read.
  await page.waitForTimeout(1_000);
  expect(await accept.count()).toBe(0);
  await expect.poll(days).toEqual(before.with(1, "Design 14-16"));
});

// Each goes under the header of its new day, and back when it is undone.
test("what comes after a bar goes under the header of its new day", async ({
  page,
}) => {
  const { days, drop, accept, undo } = await openWorks(page, "Plan Grouper", {
    rows: (
      [
        ["Design", 9, 11],
        ["Build", 12, 13],
      ] as const
    ).map(([name, from, to]) => ({ name, start: day(from), due: day(to) })),
    config: { groupBy: [{ column: "start", direction: "asc" }] },
  });
  const header = (at: number) =>
    page.getByRole("button", { name: `${String(at)}/11/2026 1` });
  await drop(4);
  await expect(header(13)).toBeVisible();
  await accept.click();
  await expect.poll(days).toEqual(["Build 16-17", "Design 13-15"]);
  await expect(header(16)).toBeVisible();
  await expect(header(12)).toHaveCount(0);
  await undo.click();
  await expect.poll(days).toEqual(["Build 12-13", "Design 13-15"]);
  await expect(header(12)).toBeVisible();
  await expect(header(16)).toHaveCount(0);
});

// An end that the table works out follows its start: what comes after is told
// by where the row will end, not by where it did.
test("rows whose end is worked out are told by where they will end", async ({
  page,
}) => {
  const { days, drop, accept, undo } = await openWorks(page, "Plan Reckoner", {
    rows: (
      [
        ["Design", 9],
        ["Build", 12],
        ["Paint", 15],
      ] as const
    ).map(([name, from]) => ({ name, start: day(from) })),
    formula: 'DATE_ADD({start}, 2, "days")',
  });
  // By less than it lasts, it runs into the next one all the same.
  await drop(1);
  await expect(
    page.getByText("2 rows to move after “Design”, which ends later now"),
  ).toBeVisible();
  await accept.click();
  await expect
    .poll(days)
    .toEqual(["Build 13-15", "Design 10-12", "Paint 16-18"]);
  await undo.click();
  await expect
    .poll(days)
    .toEqual(["Build 12-14", "Design 10-12", "Paint 15-17"]);
});
