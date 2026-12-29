import { expect, test, type Page } from "./journey";
import { accessibilityViolations, signUpWithTable } from "./setup.ts";

/**
 * What a browser's own translation does to a page, from now on: each text is
 * taken out, two `font` elements in its place hold the translated words, and
 * what is drawn afterwards is translated in turn. Here, into capitals.
 */
function translatePage(): void {
  const kept = "script, style, textarea, font, [translate=no]";
  const font = () =>
    document.createElementNS("http://www.w3.org/1999/xhtml", "font");
  const say = (text: Text) => {
    if (!text.data.trim() || text.parentElement?.closest(kept)) return;
    const [outer, inner] = [font(), font()];
    inner.append(text.data.toUpperCase());
    outer.append(inner);
    text.replaceWith(outer);
  };
  const all = (root: Node) => {
    const texts = root instanceof Text ? [root] : [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    texts.forEach(say);
  };
  all(document.body);
  new MutationObserver((changes) => {
    for (const change of changes) change.addedNodes.forEach(all);
  }).observe(document.body, { childList: true, subtree: true });
}

async function send(page: Page, path: string, data: unknown): Promise<void> {
  const response = await page.request.post(`/trpc/${path}`, { data });
  expect(response.ok(), await response.text()).toBe(true);
}

// The browser takes the app's texts out of the page. What the app wrote in
// them since was seen nowhere: a cell kept showing the value of before.
test("a page the browser translates shows what changes on it", async ({
  page,
}) => {
  await signUpWithTable(page, "Tara Translated");
  const tableId = /\/t\/([0-9a-f-]{36})/.exec(page.url())?.[1] ?? "";
  await send(page, "catalog.addColumn", {
    tableId,
    name: "due",
    label: "Due",
    fieldType: "date",
  });
  await send(page, "rows.insert", {
    tableId,
    values: { name: "Bravo", due: "2026-03-14" },
  });
  await page.reload();
  const cell = (column: string) =>
    page.locator(`[role="gridcell"][data-column="${column}"]`).first();
  await expect(cell("due")).toContainText("14/03/2026");
  await page.evaluate(translatePage);
  await expect(cell("name")).toHaveText("BRAVO");

  // A value typed, then the next one.
  for (const day of ["20", "21"]) {
    await cell("due").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type(day);
    await page.keyboard.press("Enter");
    await expect(cell("due")).toContainText(`${day}/03/2026`);
  }

  // A count beside words, on a bar that comes and goes.
  await page.getByRole("button", { name: "FILTER" }).first().click();
  const filter = page.getByRole("dialog");
  await filter.getByRole("button", { name: "ADD A CONDITION" }).click();
  await filter.getByLabel("Value").fill("Nobody");
  await filter.getByRole("button", { name: "APPLY", exact: true }).click();
  await expect(page.getByRole("button", { name: "1 FILTER" })).toBeVisible();
  await expect(cell("name")).toHaveCount(0);
  await page.getByRole("button", { name: "1 FILTER" }).click();
  await filter
    .getByRole("button", { name: /^(CLEAR|REMOVE)/ })
    .first()
    .click();
  await filter.getByRole("button", { name: "APPLY", exact: true }).click();
  await expect(cell("name")).toHaveText("BRAVO");
  expect(await accessibilityViolations(page)).toEqual([]);

  // What the app takes out, or puts before a text, is where it was drawn.
  const left = await page.evaluate(async () => {
    const line = document.createElement("p");
    const count = document.createTextNode("three");
    const words = document.createTextNode(" rows");
    line.append(count, words);
    document.body.append(line);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const translated = line.innerHTML;
    line.insertBefore(document.createElement("b"), words);
    line.removeChild(count);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const after = line.innerHTML;
    line.remove();
    return { translated, after };
  });
  expect(left).toEqual({
    translated:
      "<font><font>THREE</font></font><font><font> ROWS</font></font>",
    after: "<b></b><font><font> ROWS</font></font>",
  });
});
