import { useCallback, useMemo, useRef, useState } from "react";
import type { CatalogColumn } from "../../lib/types";
import { StepGivenUp } from "../../lib/undo-stack";

/**
 * Why a change is made: the reason given, nothing where no field touched
 * asks for one, and `false` when the person gave none, which gives the
 * change up.
 */
export type ReasonAnswer = string | undefined | false;

/** A question, until it is answered. */
type Question = { key: number; resolve: (reason: string | false) => void };

/**
 * Asks why, where a field wants a reason for every change. One question at a
 * time, in the order of the changes: the page shows it (`ReasonDialog`) and
 * hands the answer back, for that question and no other.
 */
export function useReason(columns: readonly CatalogColumn[]) {
  const [waiting, setWaiting] = useState<readonly Question[]>([]);
  const asked = useRef(0);

  const ask = useCallback(
    (touched: readonly string[]) =>
      new Promise<ReasonAnswer>((resolve) => {
        if (
          !columns.some(
            (column) => column.requireReason && touched.includes(column.name),
          )
        ) {
          resolve(undefined);
          return;
        }
        asked.current += 1;
        const question = { key: asked.current, resolve };
        setWaiting((questions) => [...questions, question]);
      }),
    [columns],
  );

  // A row deleted or brought back changes every field it holds.
  const everyField = useMemo(
    () =>
      columns
        .filter((column) => column.requireReason)
        .map((column) => column.name),
    [columns],
  );

  // The reason of a step undone or redone: given up, the step stays where
  // it was, to be tried again.
  const askForStep = useCallback(
    async (touched: readonly string[]) => {
      const reason = await ask(touched);
      if (reason === false) throw new StepGivenUp();
      return reason;
    },
    [ask],
  );

  const answer = useCallback((question: Question, reason: string | false) => {
    question.resolve(reason);
    setWaiting((questions) => questions.filter((one) => one !== question));
  }, []);

  return { ask, askForStep, everyField, asking: waiting[0], answer };
}

export type Reason = ReturnType<typeof useReason>;
