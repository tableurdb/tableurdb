/**
 * The words `box` draws before a point of the page, as a click gives it;
 * undefined where the browser does not say, or has none of them there.
 */
export function drawnBefore(
  box: Element,
  point: { clientX: number; clientY: number },
): string | undefined {
  const page = box.ownerDocument;
  // A browser of before 2026 may not have it.
  if (!("caretPositionFromPoint" in page)) return undefined;
  const at = page.caretPositionFromPoint(point.clientX, point.clientY);
  if (!at || !box.contains(at.offsetNode)) return undefined;
  const before = page.createRange();
  before.setStart(box, 0);
  before.setEnd(at.offsetNode, at.offset);
  return before.toString();
}

/**
 * Where the caret goes in `text` to stand after the words drawn of it. They
 * are its own, in its order, less what is not drawn: the marks of a formatted
 * text, the ends of its lines. Of two places it is the first one.
 */
export function caretAfter(text: string, drawn: string): number {
  let caret = 0;
  for (const char of drawn) {
    const at = text.indexOf(char, caret);
    if (at >= 0) caret = at + char.length;
  }
  return caret;
}
