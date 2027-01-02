/** What a page of Administration sends: what was changed, and no more (ADR 0311). */
import { type InstanceSettings, sameDocument } from "@tableurdb/core";

/** Of the settings a form holds, those typed otherwise than it was given them. */
export function settingsChanged(
  was: Partial<InstanceSettings>,
  typed: Partial<InstanceSettings>,
): Partial<InstanceSettings> {
  return Object.fromEntries(
    Object.entries(typed).filter(
      ([key, value]) => !sameDocument(value, was[key as keyof typeof was]),
    ),
  );
}

/** A list typed as text, and the one it was first typed over. */
export type ListDraft = { was: readonly string[]; text: string };

/** What is typed, over the list that was saved when typing began. */
export const typedOn = (
  draft: ListDraft | null,
  saved: readonly string[],
  text: string,
): ListDraft => ({ was: draft?.was ?? saved, text });
