import { createContext, useContext, useEffect } from "react";

/** Where a page of one account, group, base… gives its name to the shell. */
export const EntityTab = createContext<(name: string | undefined) => void>(
  () => {},
);

/**
 * Names the browser's tab after the one thing the page is about, before the
 * page of Administration it is under: two accounts open in two tabs were
 * both "Accounts".
 */
export function useEntityTab(name: string | undefined): void {
  const give = useContext(EntityTab);
  useEffect(() => {
    give(name);
    return () => give(undefined);
  }, [give, name]);
}
