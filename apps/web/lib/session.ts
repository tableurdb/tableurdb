import { mayRead, type Locale } from "@tableurdb/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useInOrder } from "./in-order";
import { trpc, useTRPC, type reads } from "./trpc";

export { mayRead };

/** Who asks, as every page behind a session reads it. */
export function sessionRead(api: Pick<typeof reads, "session">) {
  return {
    ...api.session.current.queryOptions(),
    staleTime: 60_000,
    // Signed out is an answer (null), not a failure: what fails is the API
    // out of reach, as while it restarts. Two more tries ride that out.
    retry: 2,
  };
}

export function useSession() {
  return useQuery(sessionRead(useTRPC()));
}

/** Tells whether the session is over, for what leaves the page to ask. */
export function useSessionEnded(): () => boolean {
  const queryClient = useQueryClient();
  const api = useTRPC();
  const key = api.session.current.queryKey();
  return () => !queryClient.getQueryData(key);
}

/**
 * The language to tell the server without being asked (ADR 0241): the one
 * shown, for an account that keeps none yet. Nothing while signed out or
 * not yet known, nor while the language shown is nobody's choice; and
 * never over the one an account keeps, which the page takes instead.
 */
export function languageToTell(
  session: { locale: Locale | null } | null | undefined,
  shown: { locale: Locale; settled: boolean },
): Locale | null {
  return session?.locale === null && shown.settled ? shown.locale : null;
}

/**
 * Tells the server the account's language, which its mail is written in
 * and its other browsers take (ADR 0219, 0241).
 */
export function useKeepLanguage(): (locale: Locale) => Promise<void> {
  const api = useTRPC();
  const queryClient = useQueryClient();
  // One after the other: of two chosen quickly and sent at once, the last one
  // answered was kept, which may be the first chosen.
  const inOrder = useInOrder();
  const chosen = useRef<Locale>(undefined);
  // The React Compiler keeps it the same between two renders, which the
  // effect that tells a first language counts on.
  return (locale) => {
    chosen.current = locale;
    return inOrder(async () => {
      await trpc.auth.setLanguage.mutate({ locale });
      // Read before the next one is kept, this one would take the page back.
      if (chosen.current !== locale) return;
      await queryClient.invalidateQueries({
        queryKey: api.session.current.queryKey(),
      });
    });
  };
}

/** `mayRead` of the session the page has. */
export function useMayRead(): boolean {
  return mayRead(useSession().data);
}

/**
 * Whether the policy asks this account for a second factor before it makes
 * a base, or a workspace (ADR 0043): said before it is asked for a name.
 */
export function factorBeforeBases(
  user: { mfaEnrolled: boolean; mfaForBases?: boolean } | null | undefined,
): boolean {
  return user?.mfaForBases === true && !user.mfaEnrolled;
}

/** The bases and tables shared with who asks, as every page lists them. */
function catalogRead(api: Pick<typeof reads, "catalog">) {
  return { ...api.catalog.list.queryOptions(), staleTime: 30_000 };
}

export function useCatalog(enabled = true) {
  const answered = useMayRead();
  return useQuery({
    ...catalogRead(useTRPC()),
    enabled: enabled && answered,
  });
}
