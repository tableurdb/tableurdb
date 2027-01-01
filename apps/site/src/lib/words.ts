/** The words the pages share, in each language of the site. */
export const LANGUAGES = ["en", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

export const REPOSITORY = "https://github.com/tableurdb/tableurdb";

/** An address of the site in a language: the documentation has one. */
export function at(language: Language, path: string): string {
  if (/^https?:/.test(path) || path.startsWith("/docs/")) return path;
  return language === "en" ? path : `/${language}${path}`;
}

export const WORDS = {
  en: {
    language: "English",
    skip: "Skip to content",
    preview:
      "The history of one row: a value corrected with its reason, then submitted, locked and signed.",
    site: "Site",
    menu: "Menu",
    features: "Features",
    uses: "Use cases",
    compare: "Compare",
    docs: "Docs",
    install: "Install",
    security: "Security",
    faq: "Questions",
    releases: "Releases",
    legal: "Legal and privacy",
    licence: "MIT License",
    source: "Source code",
    report: "Report a problem",
    product: "Product",
    help: "Help",
    project: "Project",
    otherLanguage: "Lire en français",
    noTracking: "This site sets no cookie and measures nobody.",
    names:
      "PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, Oracle, and the other product names on this site belong to their owners. They are used only to say what TableurDB works with. TableurDB is not affiliated with any of them.",
    next: "Next",
    onMadeUpData: "Every picture shows made-up data.",
    feed: "TableurDB releases",
  },
  fr: {
    language: "Français",
    skip: "Aller au contenu",
    preview:
      "L’historique d’une ligne\u00a0: une valeur corrigée avec son motif, puis soumise, verrouillée et signée.",
    site: "Site",
    menu: "Menu",
    features: "Fonctions",
    uses: "Cas d’usage",
    compare: "Comparer",
    docs: "Documentation",
    install: "Installer",
    security: "Sécurité",
    faq: "Questions",
    releases: "Versions",
    legal: "Mentions légales et vie privée",
    licence: "Licence MIT",
    source: "Code source",
    report: "Signaler un problème",
    product: "Produit",
    help: "Aide",
    project: "Projet",
    otherLanguage: "Read in English",
    noTracking: "Ce site ne dépose aucun cookie et ne mesure personne.",
    names:
      "PostgreSQL, MySQL, MariaDB, Microsoft SQL Server, Oracle et les autres noms de produits cités ici appartiennent à leurs propriétaires. Ils servent seulement à dire avec quoi TableurDB fonctionne. TableurDB n’est affilié à aucun d’eux.",
    next: "Suite",
    onMadeUpData: "Toutes les images montrent des données inventées.",
    feed: "Versions de TableurDB",
  },
} as const satisfies Record<Language, Record<string, string>>;
