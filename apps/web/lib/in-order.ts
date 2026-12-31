import { useState } from "react";
import { whileUnsent } from "./unsent-changes";

/** Carries out what it is given one after the other, whatever each ends in. */
export class InOrder {
  private last: Promise<unknown> = Promise.resolve();

  /** Runs `work` in its turn. The page is held meanwhile: left, it is lost. */
  readonly run = <T>(work: () => Promise<T>): Promise<T> => {
    const before = this.last;
    const done = whileUnsent(() => before).then(work);
    this.last = done.catch(() => undefined);
    return done;
  };
}

/** One queue for as long as its component is there. */
export function useInOrder(): InOrder["run"] {
  const [queue] = useState(() => new InOrder());
  return queue.run;
}
