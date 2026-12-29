/**
 * Names TableurDB makes up when a person gives none: a new table's grid,
 * a copy, a field or view an import found unnamed, the reason an
 * automation's writes carry. They are data everyone reads and may rename,
 * so each is written once, in one language: the one the person who asked
 * reads the app in, else the instance's default (ADR 0041).
 */

import { LOCALES, type Locale } from "./locales";
import { NAME_CHARS } from "./names";
import { cutTo } from "./plain-text";

export type NameLocale = Locale;

export type MadeNames = {
  /** The language they are written in. */
  locale: NameLocale;
  /** A new table's first view. */
  grid: string;
  /** The view on its dates of a table made from a calendar file. */
  calendar: string;
  /** A copy's name; `index` from 2 when the first is taken. */
  copy: (name: string, index?: number) => string;
  /** A base read back from one of its restore points. */
  restored: (name: string) => string;
  /** A field an import found without a name. */
  field: string;
  /** The text field of a table that came without one. */
  name: string;
  /** A view an import found without a name. */
  view: string;
  /** The reason written on the rows an automation changes. */
  automation: (name: string) => string;
  /** An account whose provider sent no name it could keep. */
  account: string;
  /** What a calendar file says of its events: an import's columns. */
  event: {
    title: string;
    start: string;
    end: string;
    allDay: string;
    location: string;
    description: string;
    status: string;
    organizer: string;
    attendees: string;
    categories: string;
    link: string;
    identifier: string;
  };
};

const NAMES: Record<NameLocale, MadeNames> = {
  en: {
    locale: "en",
    grid: "Grid",
    calendar: "Calendar",
    copy: (name, index) =>
      index === undefined ? `${name} (copy)` : `${name} (copy ${index})`,
    restored: (name) => `${name} (restored)`,
    field: "Field",
    name: "Name",
    view: "View",
    automation: (name) => `Automation “${name}”`,
    account: "Account",
    event: {
      title: "Title",
      start: "Start",
      end: "End",
      allDay: "All day",
      location: "Location",
      description: "Description",
      status: "Status",
      organizer: "Organizer",
      attendees: "Attendees",
      categories: "Categories",
      link: "Link",
      identifier: "Identifier",
    },
  },
  fr: {
    locale: "fr",
    grid: "Grille",
    calendar: "Calendrier",
    copy: (name, index) =>
      index === undefined ? `${name} (copie)` : `${name} (copie ${index})`,
    restored: (name) => `${name} (restaurée)`,
    field: "Champ",
    name: "Nom",
    view: "Vue",
    automation: (name) => `Automatisation «\u00a0${name}\u00a0»`,
    account: "Compte",
    event: {
      title: "Titre",
      start: "Début",
      end: "Fin",
      allDay: "Journée entière",
      location: "Lieu",
      description: "Description",
      status: "État",
      organizer: "Organisateur",
      attendees: "Participants",
      categories: "Catégories",
      link: "Lien",
      identifier: "Identifiant",
    },
  },
  de: {
    locale: "de",
    grid: "Raster",
    calendar: "Kalender",
    copy: (name, index) =>
      index === undefined ? `${name} (Kopie)` : `${name} (Kopie ${index})`,
    restored: (name) => `${name} (wiederhergestellt)`,
    field: "Feld",
    name: "Name",
    view: "Ansicht",
    automation: (name) => `Automatisierung „${name}“`,
    account: "Konto",
    event: {
      title: "Titel",
      start: "Beginn",
      end: "Ende",
      allDay: "Ganztägig",
      location: "Ort",
      description: "Beschreibung",
      status: "Status",
      organizer: "Organisator",
      attendees: "Teilnehmer",
      categories: "Kategorien",
      link: "Link",
      identifier: "Kennung",
    },
  },
  es: {
    locale: "es",
    grid: "Cuadrícula",
    calendar: "Calendario",
    copy: (name, index) =>
      index === undefined ? `${name} (copia)` : `${name} (copia ${index})`,
    restored: (name) => `${name} (restaurada)`,
    field: "Campo",
    name: "Nombre",
    view: "Vista",
    automation: (name) => `Automatización «${name}»`,
    account: "Cuenta",
    event: {
      title: "Título",
      start: "Inicio",
      end: "Fin",
      allDay: "Todo el día",
      location: "Lugar",
      description: "Descripción",
      status: "Estado",
      organizer: "Organizador",
      attendees: "Asistentes",
      categories: "Categorías",
      link: "Enlace",
      identifier: "Identificador",
    },
  },
  pt: {
    locale: "pt",
    grid: "Grelha",
    calendar: "Calendário",
    copy: (name, index) =>
      index === undefined ? `${name} (cópia)` : `${name} (cópia ${index})`,
    restored: (name) => `${name} (restaurada)`,
    field: "Campo",
    name: "Nome",
    view: "Vista",
    automation: (name) => `Automatização «${name}»`,
    account: "Conta",
    event: {
      title: "Título",
      start: "Início",
      end: "Fim",
      allDay: "Dia inteiro",
      location: "Local",
      description: "Descrição",
      status: "Estado",
      organizer: "Organizador",
      attendees: "Participantes",
      categories: "Categorias",
      link: "Ligação",
      identifier: "Identificador",
    },
  },
};

/** The names in a language; English, the source language, by default. */
export function madeNames(locale: NameLocale = "en"): MadeNames {
  return NAMES[locale];
}

/**
 * The first language TableurDB writes in that an `Accept-Language` header
 * prefers (`fr-CH,fr;q=0.9,en;q=0.8` → `fr`), or undefined. The app sends
 * the language it shows; other clients usually send none.
 */
export function acceptedLocale(
  header: string | null | undefined,
): NameLocale | undefined {
  if (!header) return undefined;
  const ranked = header
    .split(",")
    .slice(0, 20)
    .map((part, order) => {
      const [tag = "", ...params] = part.trim().split(";");
      const q = params
        .map((param) => /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)?.[1])
        .find((value) => value !== undefined);
      const weight = q === undefined ? 1 : Number(q);
      return {
        language: tag.trim().toLowerCase().split("-")[0] ?? "",
        weight: Number.isFinite(weight) ? weight : 0,
        order,
      };
    })
    .filter((item) => item.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.order - b.order);
  for (const { language } of ranked) {
    if ((LOCALES as readonly string[]).includes(language)) {
      return language as NameLocale;
    }
  }
  return undefined;
}

const NONE_TAKEN: ReadonlySet<string> = new Set();

/**
 * A name with the words `around` it, as long as a name may be: it gives way
 * to them. Cut after, the words would go, and two names be one.
 */
function wordedName(around: (name: string) => string, name: string): string {
  return around(cutTo(name, NAME_CHARS - around("").length).trimEnd());
}

/**
 * What a copy is called when nobody says: "Sales (copy)", else "Sales
 * (copy 2)", the first that none of `taken` is called.
 */
export function copyName(
  names: MadeNames,
  name: string,
  taken: ReadonlySet<string> = NONE_TAKEN,
): string {
  for (let index = 1; ; index += 1) {
    const made = wordedName(
      (of) => names.copy(of, index > 1 ? index : undefined),
      name,
    );
    if (!taken.has(made)) return made;
  }
}

/** What a base read back from one of its restore points is called. */
export function restoredBaseName(names: MadeNames, name: string): string {
  return wordedName((of) => names.restored(of), name);
}
