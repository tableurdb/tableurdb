import type { Locale } from "./locales";
import { ownValue } from "./own-value";

/** A state of a table's circuit, by its key and the word the circuit has for it. */
export type RowState = { key: string; label: string };

/**
 * The states of the shipped circuits, in each language: by key, `en` the word
 * the database keeps.
 */
const SHIPPED: Readonly<Record<string, Readonly<Record<Locale, string>>>> = {
  draft: {
    en: "Draft",
    fr: "Brouillon",
    de: "Entwurf",
    es: "Borrador",
    pt: "Rascunho",
  },
  submitted: {
    en: "Submitted",
    fr: "Soumise",
    de: "Eingereicht",
    es: "Enviada",
    pt: "Submetida",
  },
  locked: {
    en: "Locked",
    fr: "Verrouillée",
    de: "Gesperrt",
    es: "Bloqueada",
    pt: "Bloqueada",
  },
  signed: {
    en: "Signed",
    fr: "Signée",
    de: "Signiert",
    es: "Firmada",
    pt: "Assinada",
  },
  in_review: {
    en: "In review",
    fr: "En revue",
    de: "In Prüfung",
    es: "En revisión",
    pt: "Em revisão",
  },
  approved_once: {
    en: "Approved once",
    fr: "Approuvée une fois",
    de: "Einmal genehmigt",
    es: "Aprobada una vez",
    pt: "Aprovada uma vez",
  },
  approved: {
    en: "Approved",
    fr: "Approuvée",
    de: "Genehmigt",
    es: "Aprobada",
    pt: "Aprovada",
  },
};

/**
 * What a state is called in this language. One given another name by an owner
 * keeps its key and is called so; one known by its key alone is called as it
 * was shipped.
 */
export function stateWord(
  state: { key: string; label?: string | undefined },
  locale: Locale,
): string {
  const shipped = ownValue(SHIPPED, state.key);
  const renamed = state.label !== undefined && state.label !== shipped?.en;
  return shipped && !renamed ? shipped[locale] : (state.label ?? state.key);
}

/** The word for a row's state, found by its key among its table's. */
export function stateSaid(
  states: readonly RowState[] | null | undefined,
  key: string,
  locale: Locale,
): string {
  const state = states?.find((item) => item.key === key);
  return stateWord(state ?? { key }, locale);
}
