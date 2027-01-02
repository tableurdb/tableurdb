import { useEffect, useRef, type RefObject } from "react";

/**
 * What a page holds now, for what goes on once an answer came: whoever was
 * waiting for it may have gone on typing.
 */
export function useLatest<Held>(held: Held): Readonly<RefObject<Held>> {
  const latest = useRef(held);
  useEffect(() => {
    latest.current = held;
  });
  return latest;
}
