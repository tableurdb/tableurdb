import { LOCALES, type Locale } from "@tableurdb/core";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

// What the page shows while the app has not drawn: the document itself
// holds it, since a script that was refused or lost on the way is what
// would otherwise leave the page blank. These read the document and the
// script that runs before the app, as a browser gets them.
const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const page = read("../index.html");
const early = read("../public/theme.js");

describe("the page's head", () => {
  it("leaves digits as the app draws them, on a phone too", () => {
    const head = /<head>([\s\S]*?)<\/head>/.exec(page)?.[1] ?? "";
    expect(head).toMatch(
      /<meta name="format-detection" content="telephone=no" \/>/,
    );
  });
});

describe("the page before the app has drawn", () => {
  const root = /<div id="root"[^>]*>([\s\S]*?)<\/div>\s*<script/i.exec(
    page,
  )?.[1];

  it("holds a word and a way to reload, in each language, that need no script", () => {
    expect(root).toBeDefined();
    const reload: Record<Locale, string> = {
      en: "reload the page",
      fr: "rechargez la page",
      de: "laden Sie die Seite neu",
      es: "vuelva a cargar la página",
      pt: "volte a carregar a página",
    };
    for (const [language, action] of Object.entries(reload)) {
      const said = new RegExp(
        `<p lang="${language}">[\\s\\S]*?<a href="">${action}</a>[\\s\\S]*?</p>`,
      ).exec(root ?? "");
      expect(said, language).not.toBeNull();
    }
    // A link to the page itself reloads it: nothing to run.
    expect(root).not.toMatch(/<button|onclick|<script/i);
  });

  it("shows it only once the app is late, and without the app's style sheet", () => {
    const style = /<style>([\s\S]*?)<\/style>/.exec(page)?.[1] ?? "";
    expect(style).toMatch(/#boot\s*\{[^}]*visibility:\s*hidden/);
    expect(style).toMatch(
      /#boot\s*\{[^}]*animation:\s*boot-late 0s \d+s forwards/,
    );
    expect(style).toMatch(/@keyframes boot-late[\s\S]*visibility:\s*visible/);
    // One language at a time: English unless the page says another.
    const rules = [...style.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
      ([, selectors = "", said = ""]) => ({
        selectors: selectors.split(",").map((selector) => selector.trim()),
        shown: /display:\s*block/.test(said),
        hidden: /display:\s*none/.test(said),
      }),
    );
    const named = (kind: "shown" | "hidden", selector: string) =>
      rules.some((rule) => rule[kind] && rule.selectors.includes(selector));
    for (const language of LOCALES) {
      if (language === "en") continue;
      const own = `#boot [lang="${language}"]`;
      const page = `:root[lang="${language}"]`;
      expect(named("hidden", own), language).toBe(true);
      expect(named("shown", `${page} ${own}`), language).toBe(true);
      expect(named("hidden", `${page} #boot [lang="en"]`), language).toBe(true);
    }
    expect(style).not.toMatch(/var\(--|@import|url\(/);
  });

  it("names no base element: the policy allows none", () => {
    expect(page).not.toMatch(/<base\b/i);
  });

  it("carries no script of its own: the policy allows none", () => {
    // Each script the document names is a file: its tag has a `src`, and
    // nothing stands between the tag and the next one.
    const opened = [...page.matchAll(/<script\b([^>]*)>([^<]*)/gi)];
    expect(opened.length).toBeGreaterThan(0);
    for (const [, attributes, inside] of opened) {
      expect(attributes).toMatch(/\bsrc="/);
      expect(inside?.trim()).toBe("");
    }
  });
});

describe("the page's language, said before the app", () => {
  /** Runs the early script as a browser would, and answers the language set. */
  function language(input: {
    picked?: string | null;
    blocked?: boolean;
    languages?: string[];
    fallback?: string;
  }): string {
    const document = { documentElement: { lang: "en", dataset: {} } };
    runInNewContext(early, {
      document,
      navigator: {
        languages: input.languages ?? [],
        language: input.fallback ?? "",
      },
      window: {
        localStorage: {
          getItem: (key: string) => {
            if (input.blocked) throw new Error("blocked");
            return key === "tableurdb_locale" ? (input.picked ?? null) : null;
          },
        },
        matchMedia: () => ({ matches: false }),
      },
    });
    return document.documentElement.lang;
  }

  it.each(LOCALES)("knows %s as the app does", (locale) => {
    expect(language({ picked: locale, languages: ["it"] })).toBe(locale);
    expect(language({ languages: ["it", locale] })).toBe(locale);
  });

  it("is the one the person picked, or the browser's first the app speaks", () => {
    expect(language({ picked: "fr", languages: ["en-GB"] })).toBe("fr");
    expect(language({ picked: "en", languages: ["fr-FR"] })).toBe("en");
    expect(language({ languages: ["de-DE", "fr-CA", "en-US"] })).toBe("de");
    expect(language({ languages: ["de-AT"] })).toBe("de");
    expect(language({ languages: ["es-MX"] })).toBe("es");
    expect(language({ languages: ["pt-BR", "en"] })).toBe("pt");
    expect(language({ languages: ["en-US", "fr-FR"] })).toBe("en");
    expect(language({ languages: [], fallback: "fr" })).toBe("fr");
  });

  it("is English for a language the app does not speak, and whatever storage does", () => {
    expect(language({ languages: ["it", "ja"] })).toBe("en");
    expect(language({ picked: "xx", languages: ["it"] })).toBe("en");
    expect(language({ picked: "de", languages: ["it"] })).toBe("de");
    // Storage that refuses to be read leaves the browser's languages.
    expect(language({ blocked: true, languages: ["fr-FR"] })).toBe("fr");
    expect(language({ blocked: true, languages: [] })).toBe("en");
  });
});
