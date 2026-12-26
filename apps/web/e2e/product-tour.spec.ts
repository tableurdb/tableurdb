import { expect, type Locator, type Page, test } from "./journey";
import {
  accessibilityViolations,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

/** The ring is round what the step shows, and the card shows all it says. */
async function expectWholeCard(page: Page, tour: Locator, anchor: string) {
  const corner = async (selector: string) => {
    const box = await page.locator(selector).boundingBox();
    return box && [Math.round(box.x), Math.round(box.y)];
  };
  // The ring goes to a new step's anchor a moment after its words change.
  await expect
    .poll(async () => {
      const [x = 0, y = 0] = (await corner("[data-tour-ring]")) ?? [];
      return [x + 4, y + 4];
    })
    .toEqual(await corner(`[data-tour-anchor="${anchor}"]`));
  // The popover around the dialog is what too little room cuts.
  await expect
    .poll(() =>
      tour.evaluate(({ parentElement: card }) =>
        card ? card.scrollHeight - card.clientHeight : null,
      ),
    )
    .toBe(0);
}

/**
 * Adds a first row and types in it: nothing takes the keyboard meanwhile.
 * The tour is for a table that opens with rows, so for the next visit.
 */
async function writeFirstRow(page: Page, tour: Locator): Promise<void> {
  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await page.keyboard.type("First sample");
  await expect(page.getByRole("grid").getByRole("textbox")).toHaveValue(
    "First sample",
  );
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("gridcell", { name: "First sample" }),
  ).toBeVisible();
  await expect(tour).toHaveCount(0);
  await page.reload();
}

test("a grid that opens with rows walks the product tour once", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Tour User", { productTour: true });

  const tour = page.getByRole("dialog", { name: "Product tour" });
  await writeFirstRow(page, tour);
  await expect(tour).toBeVisible();
  await expect(tour).toContainText("Your bases");
  await expect(tour).toContainText("1 of 5");
  expect(await accessibilityViolations(page)).toEqual([]);
  await expectWholeCard(page, tour, "sidebar");

  for (const [step, anchor, title] of [
    [2, "views", "Views"],
    [3, "filter", "Filter and search"],
    [4, "rows", "Open a row"],
    [5, "command", "Jump anywhere"],
  ] as const) {
    await tour.getByRole("button", { name: "Next" }).click();
    await expect(tour).toContainText(title);
    await expect(tour).toContainText(`${step} of 5`);
    await expectWholeCard(page, tour, anchor);
  }
  await tour.getByRole("button", { name: "Finish" }).click();
  await expect(tour).toHaveCount(0);

  // The grid tips may show after the tour; the tour itself does not return.
  await page.reload();
  await page.getByRole("grid").waitFor();
  await expect(tour).toHaveCount(0);
  expect(blocked).toEqual([]);
});

test("skip ends the product tour for this browser", async ({ page }) => {
  await signUpWithTable(page, "Skip Tour", { productTour: true });
  const tour = page.getByRole("dialog", { name: "Product tour" });
  await writeFirstRow(page, tour);
  await expect(tour).toBeVisible();
  await tour.getByRole("button", { name: "Skip" }).click();
  await expect(tour).toHaveCount(0);
  await page.reload();
  await page.getByRole("grid").waitFor();
  await expect(tour).toHaveCount(0);
});

test("Escape ends the product tour for this browser", async ({ page }) => {
  await signUpWithTable(page, "Escape Tour", { productTour: true });
  const tour = page.getByRole("dialog", { name: "Product tour" });
  await writeFirstRow(page, tour);
  await expect(tour).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tour).toHaveCount(0);
  await page.reload();
  await page.getByRole("grid").waitFor();
  await expect(tour).toHaveCount(0);
});

// Each closed the other to every key and finger: a first visit by a row's
// link, as a mail gives, was a page that answered nothing.
test("on a phone, a first visit by a row's link opens the row, the tour after it", async ({
  page,
}) => {
  await signUpWithTable(page, "Linked Tour", { productTour: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const [address = "", tableId = ""] =
    /^.*\/t\/([0-9a-f-]{36})[^?]*/.exec(page.url()) ?? [];
  const inserted = await page.request.post("/trpc/rows.insert", {
    data: { tableId, values: { name: "First sample" } },
  });
  expect(inserted.ok(), await inserted.text()).toBe(true);
  const { id } = (
    (await inserted.json()) as { result: { data: { id: string } } }
  ).result.data;
  await page.goto(`${address}?row=${id}`);

  const tour = page.getByRole("dialog", { name: "Product tour" });
  const comment = page.getByPlaceholder(/^Write a comment/);
  await comment.click();
  await expect(comment).toBeFocused();
  await expect(tour).toHaveCount(0);
  expect(await accessibilityViolations(page)).toEqual([]);

  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(comment).toHaveCount(0);
  await expect(tour).toBeVisible();
  await tour.getByRole("button", { name: "Skip" }).click();
  await expect(tour).toHaveCount(0);
});
