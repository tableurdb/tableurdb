/** What says that the person goes on in a view by themselves. */
export const GESTURES = [
  "wheel",
  "pointerdown",
  "keydown",
  "touchmove",
] as const;

/** Whether a gesture is made in the view, and not in the row's panel. */
const inView = ({ target }: Event) =>
  !(target instanceof Element && target.closest("aside"));

/** Acts at the next gesture made in the view, unless told not to any more. */
export function atGesture(act: () => void): () => void {
  const waiting = new AbortController();
  for (const gesture of GESTURES) {
    window.addEventListener(
      gesture,
      (event) => {
        if (!inView(event)) return;
        waiting.abort();
        act();
      },
      { capture: true, passive: true, signal: waiting.signal },
    );
  }
  return () => waiting.abort();
}
