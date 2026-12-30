import { createContext, use } from "react";

/**
 * The most bytes a file sent to this instance may weigh: said before one is
 * chosen, and held to before it leaves, so that nobody waits for a file that
 * will be refused. Given by the shell for whoever is signed in, and by a
 * public form for its visitors; unknown, the server alone says it.
 */
export const LargestFile = createContext<number | undefined>(undefined);

export function useLargestFile(): number | undefined {
  return use(LargestFile);
}
