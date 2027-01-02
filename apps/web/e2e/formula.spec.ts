import { expect, test } from "./journey";
import {
  accessibilityViolations,
  pickFieldType,
  signUpWithTable,
  watchPolicy,
} from "./setup.ts";

// The formula editor (ADR 0021): completion of fields and functions,
// an error placed where the formula fails, and the computed column.
test("a formula field written with completion computes in the grid", async ({
  page,
}) => {
  const blocked = watchPolicy(page);
  await signUpWithTable(page, "Formula User");

  await page.getByRole("button", { name: "Add a row", exact: true }).click();
  await page.locator('[role="gridcell"][data-column="name"]').first().click();
  const saved = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await page.keyboard.type("abcd");
  await page.keyboard.press("Enter");
  await saved;

  await page.getByRole("button", { name: "Add a field" }).click();
  const dialog = page.getByRole("dialog");
  const create = dialog.getByRole("button", { name: "Create field" });
  // A field without a name is not sent: the dialog says so under it, and
  // the keyboard goes there.
  await create.click();
  await expect(dialog.getByText("Name the field.")).toBeVisible();
  await expect(dialog.getByLabel("Field name")).toBeFocused();
  await dialog.getByLabel("Field name").fill("Longueur");
  await expect(dialog.getByText("Name the field.")).toBeHidden();
  await pickFieldType(page, dialog, "Formula");
  const editor = dialog.getByRole("textbox", { name: "Formula" });
  // CodeMirror loads with the first formula.
  await expect(editor).toBeVisible();
  // An empty formula is not sent either.
  const status = dialog.getByRole("status");
  await create.click();
  await expect(status).toHaveText("Write the formula.");
  await expect(editor).toBeFocused();

  // The palette says what a function does, found by what it does, and
  // writes it with the cursor between its parentheses.
  const help = dialog.getByTestId("formula-fn-help");
  await dialog.getByLabel("Search functions").fill("characters");
  const len = dialog.getByRole("button", { name: "LEN", exact: true });
  await len.hover();
  await expect(help).toContainText("LEN(text)");
  await expect(help).toContainText("The number of characters.");
  await expect(help).toContainText("LEN({Name})");
  await len.click();
  await expect(editor).toHaveText("LEN()");
  await page.keyboard.type("1");
  await expect(editor).toHaveText("LEN(1)");
  await dialog.getByLabel("Search functions").fill("");
  // Every function is a button, and each is a target a finger finds:
  // sixteen pixels tall, in rows four pixels apart, they were not.
  await expect(
    dialog.getByRole("button", { name: "IF", exact: true }),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);

  // An unknown function is named under the editor, underlined, and not
  // sent.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("LENN(");
  await expect(status).toHaveText(/LENN/);
  await expect(dialog.locator(".cm-lintRange-error")).toHaveCount(1);
  await create.click();
  await expect(editor).toBeFocused();
  await expect(status).toHaveText(/LENN/);

  // Typed fast on a busy page, every key stays: the page drew a text the
  // editor had sent a moment before, and wrote it back over what was
  // typed since (Firefox lost a key in one formula of five so).
  for (let busy = 2; busy < 10; busy += 1) {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.evaluate((hold) => {
      const held = window as unknown as { busy?: number };
      held.busy = window.setInterval(() => {
        const end = performance.now() + hold;
        while (performance.now() < end) {
          // Hold the thread, as a slow machine does.
        }
      }, 3);
    }, busy);
    const fast = `1+22+333+4444+55555+666666+abcd+${String(busy)}`;
    await page.keyboard.type(fast);
    await page.evaluate(() => {
      window.clearInterval((window as unknown as { busy?: number }).busy);
    });
    await expect(editor).toHaveText(fast);
  }

  // A function called wrongly is shown as it is called, and what stands
  // where nothing reads it is named.
  const write = async (text: string) => {
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText(text);
  };
  await write("ROUND()");
  await expect(status).toHaveText(
    "Invalid arguments for: ROUND(number, [decimals])",
  );
  await write("{Name} {Name}");
  await expect(status).toHaveText("Not expected here: {Name}");
  // As a word processor writes it.
  await write("{Name} & “ × ” & {Name}");
  await expect(status).toHaveText("");

  // A completion chosen before a parenthesis already open, and inside a
  // field already closed, leaves a formula that reads.
  await write("({Name})");
  await page.keyboard.press("Home");
  await page.keyboard.type("le");
  await dialog.getByRole("option", { name: /^LEN/ }).click();
  await expect(editor).toHaveText("LEN({Name})");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("n");
  await dialog.getByRole("option", { name: "{Name}" }).click();
  await expect(editor).toHaveText("LEN({Name})");

  // Escape closes the list, and only the list: the dialog keeps the
  // formula and asks nothing.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("le");
  const list = dialog.getByRole("listbox", { name: "Completions" });
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  await expect(editor).toBeFocused();

  // On a phone what explains one function covers none of the others.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("dat");
  await expect(page.locator(".cm-completionInfo")).toBeVisible();
  const covered = () =>
    list.getByRole("option").evaluateAll((options) =>
      options
        .filter((option) => {
          const { left, top, width, height } = option.getBoundingClientRect();
          const at = document.elementFromPoint(
            left + width / 2,
            top + height / 2,
          );
          return !option.contains(at);
        })
        .map((option) => option.textContent),
    );
  expect(await list.getByRole("option").count()).toBeGreaterThan(3);
  await expect.poll(covered).toEqual([]);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 720 });
  await editor.click();

  // Start again with completion: a function, then a field.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("le");
  await dialog.getByRole("option", { name: /^LEN/ }).click();
  await page.keyboard.type("{N");
  await dialog.getByRole("option", { name: "{Name}" }).click();
  await expect(editor).toHaveText("LEN({Name})");
  await expect(status).toHaveText("");

  await create.click();
  await expect(dialog).toBeHidden();
  await expect(
    page.locator('[role="gridcell"][aria-label^="Longueur:"]').first(),
  ).toHaveAttribute("aria-label", "Longueur: 4");

  // A formula made a rule of its rows (ADR 0233): a change that leaves it
  // false is refused, and the refusal reads the name its maker gave it.
  await page.getByRole("button", { name: "Add a field" }).click();
  await dialog.getByLabel("Field name").fill("Name of five letters at most");
  await pickFieldType(page, dialog, "Formula");
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("LEN({N");
  await dialog.getByRole("option", { name: "{Name}" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" <= 5");
  await expect(editor).toHaveText("LEN({Name}) <= 5");
  const rule = dialog.getByLabel("Refuse a row where this reads false");
  await rule.check();
  await expect(
    dialog.getByText("Rows already there stay until one of those fields"),
  ).toBeVisible();
  expect(await accessibilityViolations(page)).toEqual([]);
  await create.click();
  await expect(dialog).toBeHidden();

  const name = page.locator('[role="gridcell"][data-column="name"]').first();
  await name.click();
  await page.keyboard.type("abcdefgh");
  await page.keyboard.press("Enter");
  // The notice keeps what was typed, as for any write refused.
  await expect(
    page.locator("[data-sonner-toast]").filter({
      hasText:
        "A rule of this table refuses the row: Name of five letters at most",
    }),
  ).toContainText("What you typed: abcdefgh");
  await expect(name).toHaveText("abcd");
  // What the rule takes is written as before.
  const kept = page.waitForResponse(
    (response) => response.url().includes("rows.updateMany") && response.ok(),
  );
  await name.click();
  await page.keyboard.type("abc");
  await page.keyboard.press("Enter");
  await kept;
  await expect(name).toHaveText("abc");
  expect(blocked).toEqual([]);
});
