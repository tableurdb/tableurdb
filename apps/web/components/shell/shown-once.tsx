import { type ReactNode, useId } from "react";

/**
 * It takes the keyboard as it appears: in sight, and read out. The list above
 * it is then read again, and a line longer: it stays in sight as that grows,
 * for as long as the keyboard is there.
 */
const take = (element: HTMLElement | null) => {
  if (!element?.parentElement) return;
  element.focus();
  const observer = new ResizeObserver(() => {
    if (element.contains(document.activeElement)) {
      element.scrollIntoView({ block: "nearest" });
    }
  });
  observer.observe(element.parentElement);
  return () => observer.disconnect();
};

/**
 * What is shown one time only, a token or a secret just made, under the
 * words that say so. The list above it may be long, and the button that made
 * it far: who did not see it there would lose it.
 */
export function ShownOnce({
  say,
  children,
}: {
  say: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div
      ref={take}
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
      className="flex flex-col gap-2 rounded-md border border-primary/40 bg-primary/5 p-3"
    >
      <p id={id}>{say}</p>
      {children}
    </div>
  );
}
