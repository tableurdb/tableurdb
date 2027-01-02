import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import FormattedText from "./formatted-text";

i18n.load("en", {});
i18n.activate("en");

/** What is drawn, without the looks: no class, no wrapper. */
const drawn = (text: string) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(FormattedText, { text }),
    ),
  )
    .replace(/ (?:class|target|rel)="[^"]*"/g, "")
    .replace(/^<div>(.*)<\/div>$/s, "$1");

describe("a formatted text", () => {
  it.each([
    [
      "titles, under the row's own name, and the lines as they were ended",
      "# One\n## Two\n\nA line\nand the next",
      "<h3>One</h3><h4>Two</h4><p>A line<br/>and the next</p>",
    ],
    [
      "words in bold, in italics, struck out, and code as it is",
      "A **bold *both* word**, ~~gone~~, `a*b*c`",
      "<p>A <strong>bold <em>both</em> word</strong>, <del>gone</del>, <code>a*b*c</code></p>",
    ],
    [
      "lists in one another, and numbers from where they start",
      "- a\n- b\n  - c\n\n3. x\n4. y",
      '<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul><ol start="3"><li>x</li><li>y</li></ol>',
    ],
    [
      "quotes, rules and code of several lines",
      "> said\n> twice\n\n---\n\n```js\nlet a = 1 < 2;\n```",
      "<blockquote><p>said<br/>twice</p></blockquote><hr/><pre>let a = 1 &lt; 2;</pre>",
    ],
    [
      "tables",
      "| a | b |\n|---|--:|\n| 1 | **2** |",
      '<table><thead><tr><th scope="col">a</th><th scope="col">b</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table>',
    ],
    [
      "what is no mark",
      "2 * 3 * 4, snake_case_name, \\*not\\*",
      "<p>2 * 3 * 4, snake_case_name, *not*</p>",
    ],
  ])("draws %s", (_what, text, expected) => {
    expect(drawn(text)).toBe(expected);
  });

  it("draws a task ticked or not", () => {
    const tasks = drawn("- [ ] to do\n- [x] done");
    expect(tasks).toMatch(/aria-label="unchecked".*to do.*"checked".*done/);
    expect(tasks).not.toContain("[");
  });

  it("follows links to the web and to mailboxes", () => {
    expect(
      drawn(
        "[site](https://example.org/a) https://example.com/x www.example.org a@example.org",
      ),
    ).toBe(
      '<p><a href="https://example.org/a">site</a> <a href="https://example.com/x">https://example.com/x</a> <a href="http://www.example.org">www.example.org</a> <a href="mailto:a@example.org">a@example.org</a></p>',
    );
  });

  it.each([
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x](data:text/html,hi)",
    "[x](/settings)",
    "[x](mailto:nobody)",
    // The words name a site, and the link opens another.
    "[https://bank.example](https://evil.example)",
    "[**www.bank.example**/in](https://evil.example)",
    "[Go to https://bank.example.](https://evil.example)",
    "[evil.example, once www.bank.example](https://evil.example)",
    "[Our bank (https://bank.example)](https://evil.example)",
    "[https://bank.example/in](mailto:a@evil.example)",
    // No address, and read as one all the same.
    "[https://bank.example:80443/in](https://evil.example)",
    "[https://help@bank.example/in](https://evil.example)",
    "[https://bank.example%/in](https://evil.example)",
    "[www.bank.example:99999](https://evil.example)",
    // Signs nobody sees: one of no width, a hyphen, one that turns the words.
    "[https://bank\u200b.example/in](https://evil.example)",
    "[ht\u00adtps://bank.example/in](https://evil.example)",
    "[\u202eni/elpmaxe.knab//:sptth](https://evil.example)",
  ])("leaves %s as it was typed", (text) => {
    expect(drawn(text)).toBe(`<p>${text}</p>`);
  });

  it("follows a link whose words hold its own address, or none", () => {
    const own = "[Go to https://example.org/a, now](https://example.org/b)";
    expect(drawn(own)).toBe(
      '<p><a href="https://example.org/b">Go to https://example.org/a, now</a></p>',
    );
    // The point that ends a sentence is not of the address.
    expect(drawn("[See https://example.org.](https://example.org/b)")).toBe(
      '<p><a href="https://example.org/b">See https://example.org.</a></p>',
    );
    // A file's name reads as a site's: words that are no address say none.
    expect(drawn("[report.zip](https://example.org/r)")).toBe(
      '<p><a href="https://example.org/r">report.zip</a></p>',
    );
  });

  it("names a picture and never fetches it", () => {
    expect(
      drawn("![plan](https://example.org/p.png) ![](https://example.org/q)"),
    ).toBe(
      '<p><a href="https://example.org/p.png">plan</a> <a href="https://example.org/q">https://example.org/q</a></p>',
    );
  });

  it("shows HTML as the text it is", () => {
    const html = drawn(
      "<b>hi</b> <img src=x onerror=alert(1)>\n<div>\nblock\n</div>",
    );
    expect(html).toBe(
      "<p>&lt;b&gt;hi&lt;/b&gt; &lt;img src=x onerror=alert(1)&gt;<br/>&lt;div&gt;<br/>block<br/>&lt;/div&gt;</p>",
    );
  });

  it("hides nothing, and takes no line for what it was not meant as", () => {
    expect(drawn("    set in\nCourses\n---\nTotal\n===")).toBe(
      "<p>set in<br/>Courses</p><hr/><p>Total<br/>===</p>",
    );
    expect(drawn("[a]: note\n\n[a] [b][a]")).toBe(
      "<p>[a]: note</p><p>[a] [b][a]</p>",
    );
  });

  it("shows a character's reference, and an ampersand beside it, as typed", () => {
    expect(drawn("R&#38;D, Tom & Jerry &#169; **A&#38;B**")).toBe(
      "<p>R&amp;#38;D, Tom &amp; Jerry &amp;#169; <strong>A&amp;#38;B</strong></p>",
    );
  });

  it("draws a text made to be slow as it was typed", () => {
    // As long as a field keeps, each mark that opens met by all the others.
    const hostile = ["*", "_", "**", "~~"].map((mark) => {
      const piece = `${mark}a `;
      return `${piece.repeat(Math.floor(19_990 / piece.length))}a${mark}`;
    });
    const started = performance.now();
    for (const text of hostile) expect(drawn(text)).toBe(`<p>${text}</p>`);
    // Some 20 ms for the four; read mark by mark, from one to five seconds each.
    expect(performance.now() - started).toBeLessThan(1_000);
    // One paragraph's marks take nothing from the others.
    expect(drawn(`${hostile[0]}\n\n**b**`)).toContain("<strong>b</strong>");
    expect(drawn("**a** ".repeat(60)).split("<strong>")).toHaveLength(61);
    // A client's own column may hold more than a field keeps.
    const endless = "**a** ".repeat(4_000);
    expect(drawn(endless)).toBe(`<span>${endless}</span>`);
  });

  it("draws a table made to be endless as it was typed", () => {
    const wide = (columns: number, lines: number) =>
      `${"|a".repeat(columns)}|\n${"|-".repeat(columns)}|\n${"b\n".repeat(lines)}`;
    const started = performance.now();
    for (const columns of [100, 500, 2_400]) {
      const text = wide(columns, (19_990 - 4 * columns) / 2);
      expect(drawn(text)).not.toContain("<table>");
      expect(drawn(`> ${text.replaceAll("\n", "\n> ")}`)).not.toContain(
        "<table>",
      );
    }
    // Some 50 ms for the six; its lines filled, from four seconds to minutes.
    expect(performance.now() - started).toBeLessThan(2_000);
    // Lines left short in an ordinary one are filled as before.
    expect(drawn(wide(8, 3)).split("<td>")).toHaveLength(25);
  });

  it("draws quotes without end as they were typed", () => {
    // Too deep to be read: the whole text. Deep, and read: its last part.
    const endless = ">".repeat(20_000);
    expect(drawn(endless)).toBe(`<span>${"&gt;".repeat(20_000)}</span>`);
    const deep = drawn(`${"> ".repeat(40)}end`);
    expect(deep.split("<blockquote>")).toHaveLength(14);
    expect(deep).toContain("end");
  });
});
