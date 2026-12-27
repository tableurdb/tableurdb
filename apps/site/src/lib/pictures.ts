import { imageSizeFromFile } from "./size";
import type { Language } from "./words";

/**
 * The pictures of the product: each taken in both languages and both
 * themes, whole and cut for a phone (public/shots/).
 */
export function figure(
  language: Language,
  name: string,
  alt: string,
  caption?: string,
  eager = false,
): string {
  const at = (theme: string, narrow = "") =>
    `/shots/${name}-${language}-${theme}${narrow}.webp`;
  const wide = imageSizeFromFile(`public${at("light")}`);
  const narrow = imageSizeFromFile(`public${at("light", "-narrow")}`);
  const source = (theme: string, small: boolean) => {
    const media = [
      small ? "(max-width: 640px)" : "",
      theme === "dark" ? "(prefers-color-scheme: dark)" : "",
    ].filter(Boolean);
    const { width, height } = small ? narrow : wide;
    return `<source media="${media.join(" and ")}" srcset="${at(theme, small ? "-narrow" : "")}" width="${width}" height="${height}">`;
  };
  const upright = wide.height > wide.width ? " shot-upright" : "";
  return [
    `<figure class="shot${upright}"><picture>`,
    source("dark", true),
    source("light", true),
    source("dark", false),
    `<img src="${at("light")}" width="${wide.width}" height="${wide.height}" alt="${escape(alt)}"${eager ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async">`,
    `</picture>`,
    caption ? `<figcaption>${escape(caption)}</figcaption>` : "",
    `</figure>`,
  ].join("");
}

const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");

const unescape = (text: string) =>
  text
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&#x27;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");

/** A table that is wider than a phone scrolls by itself, keyboard included. */
export const scrollTables = (html: string) =>
  html
    .replaceAll("<table>", '<div class="scroll" tabindex="0"><table>')
    .replaceAll("</table>", "</table></div>");

/** `![what it shows](shot:name "caption")` in a page's text, as its picture. */
export function withPictures(language: Language, html: string): string {
  const drawn = html.replace(
    /<p>\s*(<img [^>]*src="shot:[^>]*>)\s*<\/p>/g,
    (_, tag: string) => {
      const read = (name: string) =>
        new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];
      const name = read("src")?.slice("shot:".length) ?? "";
      return figure(
        language,
        name,
        unescape(read("alt") ?? ""),
        unescape(read("title") ?? "") || undefined,
      );
    },
  );
  if (drawn.includes("shot:")) throw new Error("A picture was not drawn");
  return scrollTables(drawn);
}

/** The parts of a page's text: what comes before a heading, then each one. */
export function parts(html: string): { heading: string; body: string }[] {
  return html
    .split(/(?=<h2[ >])/)
    .filter((part) => part.trim() !== "")
    .map((part) => {
      const heading = /^<h2[^>]*>.*?<\/h2>/s.exec(part)?.[0] ?? "";
      return { heading, body: part.slice(heading.length) };
    });
}
