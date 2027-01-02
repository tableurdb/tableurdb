import { useCallback, useState } from "react";

/** A question, until it is answered. */
type Question = { count: number; resolve: (yes: boolean) => void };

/**
 * Asks before rows are deleted where nothing brings them back: a table of
 * another database that takes no new row from here. The page shows the
 * question (`ForGoodDialog`) and hands the answer back.
 */
export function useForGood() {
  const [asking, setAsking] = useState<Question>();
  const ask = useCallback(
    (count: number) =>
      new Promise<boolean>((resolve) => {
        setAsking((before) => {
          before?.resolve(false);
          return { count, resolve };
        });
      }),
    [],
  );
  const answer = useCallback((question: Question, yes: boolean) => {
    question.resolve(yes);
    setAsking((now) => (now === question ? undefined : now));
  }, []);
  return { ask, asking, answer };
}
