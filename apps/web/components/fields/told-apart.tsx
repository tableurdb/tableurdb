import type { ReactElement, ReactNode } from "react";

/**
 * The same chips, or fields, with a space between them in the page's text. A
 * cell that holds several things draws each as a chip, and nothing between
 * them: read as text, "Red" and "Green" ran together as "RedGreen",
 * which the cell's name ("Tags: Red, Green") does not hold. Someone who
 * speaks to the page says what they see (WCAG 2.5.3). The space draws
 * nothing in a row of chips.
 */
export function spaced(chips: readonly ReactElement[]): ReactNode[] {
  return chips.flatMap((chip, index) => (index === 0 ? [chip] : [" ", chip]));
}

/**
 * What is drawn without a word (a box, stars, a picture) where it is read in
 * the middle of a longer name: in brackets that only the name holds, as what
 * it adds to the words one sees. Without them, these words no longer follow
 * one another in the name.
 */
export function InBrackets({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="sr-only">(</span>
      {children}
      <span className="sr-only">)</span>
    </>
  );
}
