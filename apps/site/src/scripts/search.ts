import { saysWhatWasTyped } from "./found-words";

/** The search of the documentation, on the visitor's machine alone. */
type Found = {
  url: string;
  excerpt: string;
  /** The page's words, and the places among them of those found. */
  content: string;
  locations: number[];
  meta: { title?: string };
  sub_results: { title: string; url: string; excerpt: string }[];
};
type Index = {
  debouncedSearch: (
    words: string,
  ) => Promise<{ results: { data: () => Promise<Found> }[] } | null>;
};

const form = document.querySelector<HTMLFormElement>("[data-search]");
const field = form?.querySelector<HTMLInputElement>("input");
const count = document.querySelector<HTMLElement>("[data-count]");
const list = document.querySelector<HTMLOListElement>("[data-found]");
const SHOWN = 20;

/** An excerpt marks the words found with <mark>, and holds no other tag. */
function excerptOf(html: string): HTMLElement {
  const line = document.createElement("p");
  const text = new DOMParser().parseFromString(html, "text/html").body;
  for (const node of text.childNodes) {
    if (node instanceof HTMLElement && node.tagName === "MARK") {
      const mark = document.createElement("mark");
      mark.textContent = node.textContent;
      line.append(mark);
    } else {
      line.append(node.textContent ?? "");
    }
  }
  return line;
}

if (form && field && count && list) {
  const address = "/pagefind/pagefind.js";
  const index = import(/* @vite-ignore */ address) as Promise<Index>;
  /**
   * The index writes to the console that a part of it did not come, and
   * answers as for a word no page holds: a small file of its own tells them
   * apart.
   */
  const reached = async (): Promise<boolean> =>
    (await fetch("/pagefind/pagefind-entry.json", { cache: "no-store" })).ok;
  const look = async (words: string): Promise<void> => {
    const here = new URL(location.href);
    if (words) here.searchParams.set("q", words);
    else here.searchParams.delete("q");
    history.replaceState(null, "", here);
    if (words === "") {
      list.replaceChildren();
      count.textContent = "";
      return;
    }
    const answer = await (await index).debouncedSearch(words);
    // Null: another word was typed since, whose own search answers.
    if (answer === null) return;
    if (answer.results.length === 0 && !(await reached())) {
      throw new Error("the index did not come");
    }
    const read = await Promise.all(
      answer.results.map((result) => result.data()),
    );
    // Another word was typed while the pages came, or this one taken back.
    if (field.value.trim() !== words) return;
    const found = read.filter(({ content, locations }) => {
      const held = content.split(/\s+/);
      return saysWhatWasTyped(
        words,
        locations.map((at) => held[at] ?? ""),
      );
    });
    list.replaceChildren(
      ...found.slice(0, SHOWN).map((page) => {
        const best = page.sub_results[0];
        const line = document.createElement("li");
        const link = document.createElement("a");
        const title = page.meta.title ?? page.url;
        link.href = best?.url ?? page.url;
        link.textContent =
          best && best.title !== title ? `${title}: ${best.title}` : title;
        line.append(link, excerptOf(best?.excerpt ?? page.excerpt));
        return line;
      }),
    );
    const total = found.length;
    count.textContent =
      total === 0
        ? `Nothing found for “${words}”. Try fewer or simpler words.`
        : `${total} ${total === 1 ? "page" : "pages"}${total > SHOWN ? `, the first ${SHOWN} shown` : ""}`;
  };
  const start = (): void => {
    const words = field.value.trim();
    look(words).catch(() => {
      if (field.value.trim() !== words) return;
      list.replaceChildren();
      count.textContent =
        "The search did not answer. Check the connection and reload the page, or use the menu.";
    });
  };
  field.value = new URL(location.href).searchParams.get("q") ?? "";
  field.addEventListener("input", start);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    start();
  });
  field.focus();
  start();
}
