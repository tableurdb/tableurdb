import type { AdminSection } from "./admin-sections";

/** Folds case and accents: "sécurité" finds "Securite", "TLS" finds "tls". */
export function folded(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * The sections and pages of Administration that hold every word typed in
 * "Find a setting", read in a page's name, its section's and its keywords,
 * or in the name of one of its settings: the page then keeps the settings
 * found, to be led to. A section keeps only the pages found, and goes when
 * none is; nothing typed finds every page, and names no setting.
 */
export function findSettings(
  sections: readonly AdminSection[],
  typed: string,
): AdminSection[] {
  const words = folded(typed).split(/\s+/).filter(Boolean);
  const holds = (text: string) => {
    const read = folded(text);
    return words.every((word) => read.includes(word));
  };
  return sections.flatMap((section) => {
    const pages = section.pages.flatMap((page) => {
      const settings =
        words.length === 0
          ? []
          : (page.settings ?? []).filter((setting) => holds(setting.name));
      const named = `${section.label} ${page.label} ${page.keywords ?? ""}`;
      return settings.length > 0 || holds(named) ? [{ ...page, settings }] : [];
    });
    return pages.length > 0 ? [{ ...section, pages }] : [];
  });
}
