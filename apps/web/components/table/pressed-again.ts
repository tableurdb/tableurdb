import { useEffect, useRef } from "react";

/**
 * A row opened by a click, pressed again at once: the panel that opens beside
 * the view has moved what it draws, and the second press of a double click
 * fell on another row, which opened in the first one's place. It is passed
 * over wherever it falls. Gives what to call as a row opens from the view.
 */
export function useOpenedOnce(): () => void {
  const opened = useRef(false);
  useEffect(() => {
    const listening = new AbortController();
    const passOver = (event: MouseEvent) => {
      // The first press of another gesture.
      if (event.detail < 2) {
        if (event.type === "mousedown") opened.current = false;
        return;
      }
      if (!opened.current) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const kind of ["mousedown", "click", "dblclick"] as const) {
      window.addEventListener(kind, passOver, {
        capture: true,
        signal: listening.signal,
      });
    }
    return () => listening.abort();
  }, []);
  return () => {
    opened.current = true;
  };
}
