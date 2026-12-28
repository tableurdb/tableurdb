import { useRef, useState } from "react";

/**
 * A setting made of several controls, saved at each: what the reader chose
 * last, until the page has read it back. A second control moved before then
 * starts from the first one's choice, which starting from what the page knew
 * undid; and it is sent after it. `send` ends once the page has read again.
 */
export function useLastChoice<T>(
  known: T,
  send: (value: T) => Promise<unknown>,
): [shown: T, choose: (value: T) => void] {
  const [chosen, setChosen] = useState<{ value: T } | null>(null);
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  const choose = (value: T) => {
    const mine = { value };
    setChosen(mine);
    const read = () => {
      setChosen((now) => (now === mine ? null : now));
    };
    turn.current = turn.current.then(() => send(value)).then(read, read);
  };
  return [chosen ? chosen.value : known, choose];
}
