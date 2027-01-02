import { useState } from "react";
import { SecretWhole } from "../../lib/unheard";

/** A connection of the instance, and when it was saved. */
type Saved = { updatedAt: string | null };

/** How one is read and saved. */
type Procedures<Sent> = {
  get: { query: () => Promise<Saved> };
  update: { mutate: (input: Sent) => Promise<Saved> };
};

/**
 * What the form of a connection holds. It is saved whole (ADR 0311), in
 * place of the one shown as the first of it was typed: one read again since,
 * a colleague's, is not taken for what was on screen.
 */
export function useConnectionForm<
  Typed extends object,
  Kept extends Saved,
  Sent extends { opened?: string | null | undefined },
>(
  query: {
    data: Kept | undefined;
    refetch: (options: { throwOnError: true }) => Promise<unknown>;
  },
  procedures: Procedures<Sent>,
  /** What its fields hold while nothing is typed in them. */
  untouched: Typed,
) {
  const [draft, setDraft] = useState<{ opened: Kept; typed: Typed } | null>(
    null,
  );
  const [whole] = useState(
    () => new SecretWhole<Saved, Sent>((kept) => kept.updatedAt),
  );
  const shown = draft?.opened ?? query.data;
  const forget = () => setDraft(null);
  return {
    shown,
    typed: draft?.typed ?? untouched,
    change: (part: Typed) => {
      if (!shown) return;
      setDraft((now) => ({
        opened: now?.opened ?? shown,
        typed: { ...now?.typed, ...part },
      }));
    },
    forget,
    /** Saves it over the one shown, or `over` whichever is kept now. */
    save: async (sent: Sent, over: boolean) => {
      if (!shown) return;
      await whole.save({
        opened: shown,
        sent,
        any: over,
        read: () => procedures.get.query(),
        write: (one, kept) =>
          procedures.update.mutate({
            ...one,
            opened: kept ? kept.updatedAt : undefined,
          }),
      });
    },
    /** Drops what was typed for the one kept now. */
    readTheirs: async () => {
      await query.refetch({ throwOnError: true });
      forget();
    },
  };
}
