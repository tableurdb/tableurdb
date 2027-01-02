import { useEffect, useEffectEvent, useState } from "react";
import { useSession, useSessionEnded } from "./session";
import { unsentWords } from "./unsent-words";

/**
 * What a form held when the session ended under it, for it to open on once the
 * same person is back; `form` names it, and what it is filled for. It is what
 * that form gave `useKeptForm`, or nothing.
 */
export function useBegunForm(form: string): unknown {
  const person = useSession().data?.id;
  const [begun] = useState(() => unsentWords.formOf(person, form));
  return begun;
}

/**
 * Keeps what a form holds if the session ends under it (`useBegunForm`).
 * Nothing, `undefined`, while it says no more than what it opened on; and
 * never a secret, which its person types again.
 */
export function useKeptForm(form: string, held: unknown): void {
  const sessionEnded = useSessionEnded();
  const gone = useEffectEvent(() => {
    if (held !== undefined && sessionEnded()) unsentWords.keepForm(form, held);
  });
  useEffect(() => {
    unsentWords.formOpened(form);
    return () => gone();
  }, [form]);
}
