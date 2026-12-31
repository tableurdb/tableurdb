import { expect, type Page } from "./journey";
import { signUpWithTable } from "./setup.ts";

/** Sends a change to the API with the page's session, as the app does. */
export async function send(
  page: Page,
  path: string,
  data: unknown,
): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

/** A list of five rows, one under another where they are parts of it. */
export async function openPlan(page: Page, person: string) {
  await signUpWithTable(page, person);
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.addRelation", {
    tableId,
    name: "parent",
    label: "Parent",
    kind: "one_to_many",
    targetTableId: tableId,
  });
  const added = await page.request.post("/trpc/rows.insertMany", {
    data: {
      tableId,
      rows: ["House", "Roof", "Tiles", "Garden", "Fence"].map((name) => ({
        name,
      })),
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const [house, roof, tiles] = (
    (await added.json()) as { result: { data: { ids: string[] } } }
  ).result.data.ids;
  for (const [rowId, above] of [
    [roof, house],
    [tiles, roof],
  ]) {
    await send(page, "rows.setLinks", {
      tableId,
      rowId,
      column: "parent",
      targetIds: [above],
    });
  }
  await send(page, "catalog.createView", {
    tableId,
    name: "Plan",
    viewType: "list",
  });
  await page.reload();
  await page.getByRole("link", { name: "Plan", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Rows" });
  const line = (name: string) =>
    tree.getByRole("treeitem", { name, exact: true });
  const under = (name: string) =>
    page.getByRole("button", { name: `Add a row under ${name}`, exact: true });
  const title = tree.getByRole("textbox", { name: "Name" });
  const panel = page.getByRole("complementary", { name: "Row details" });
  /** The lines as they are drawn, each after the dashes of its level. */
  const plan = () =>
    tree.getByRole("treeitem").evaluateAll((lines) =>
      lines
        .toSorted(
          (left, right) =>
            left.getBoundingClientRect().top -
            right.getBoundingClientRect().top,
        )
        .map((item) => {
          const level = Number(item.getAttribute("aria-level"));
          const field = item.querySelector("input");
          const said = field
            ? `[${field.value}]`
            : (item.querySelector(".truncate") ?? item).textContent;
          return "-".repeat(level - 1) + said;
        }),
    );
  await expect
    .poll(plan)
    .toEqual(["House", "-Roof", "--Tiles", "Garden", "Fence"]);
  return { tableId, tree, line, under, title, panel, plan };
}
