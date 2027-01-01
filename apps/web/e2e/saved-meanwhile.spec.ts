import { expect, test, type Page } from "./journey";
import { formAsking, signUpWithTable } from "./setup.ts";

/** The base and the table a journey starts on. */
function placeOf(page: Page) {
  const [, baseId = "", tableId = ""] =
    /\/b\/([0-9a-f-]{36})\/t\/([0-9a-f-]{36})/.exec(page.url()) ?? [];
  return { baseId, tableId };
}

/** What the server answers this page for a read. */
async function read<T>(page: Page, path: string, input: object): Promise<T> {
  const response = await page.request.get(
    `/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
  );
  return ((await response.json()) as { result: { data: T } }).result.data;
}

test("a text of a form left alone keeps what a colleague wrote", async ({
  page,
}) => {
  await signUpWithTable(page, "Form Pair");
  const { baseId, tableId } = placeOf(page);
  const { made, view } = await formAsking(page, "Ask", [
    ["mail", "Mail", "email"],
  ]);
  const theirs = (form: object) =>
    made("catalog.updateView", { viewId: view.id, patch: { form } });
  const stored = async () => {
    const { views } = await read<{
      views: Array<{ id: string; config: { form?: object } }>;
    }>(page, "catalog.views", { tableId });
    return views.find(({ id }) => id === view.id)?.config.form;
  };
  await theirs({ title: "First", description: "To all" });
  await page.goto(`/b/${baseId}/t/${tableId}/${view.id}`);
  const title = page.getByLabel("Form title");
  const description = page.getByLabel("Form description");
  await expect(title).toHaveValue("First");

  // Gone through from the keyboard with nothing typed, the page sends
  // nothing, and the words a colleague wrote meanwhile stay.
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("catalog.updateView")) {
      sent.push(request.postData() ?? "");
    }
  });
  await title.focus();
  await theirs({ title: "Theirs" });
  await page.keyboard.press("Tab");
  await expect(description).toBeFocused();
  await expect(title).toHaveValue("Theirs");
  expect(await stored()).toEqual({ title: "Theirs", description: "To all" });
  expect(sent).toEqual([]);

  // What is typed is saved alone, and undone alone.
  await description.fill("To all of you");
  await theirs({ title: "Theirs again" });
  await page.keyboard.press("Tab");
  await expect
    .poll(stored)
    .toEqual({ title: "Theirs again", description: "To all of you" });
  expect(sent).toHaveLength(1);
  expect(sent[0]).not.toContain("title");
  await description.fill("");
  await page.keyboard.press("Tab");
  await expect.poll(stored).toEqual({ title: "Theirs again" });
});
