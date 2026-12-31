/**
 * A short sum of a text, to compare two without keeping either: what a view
 * searches or groups by may hold someone's name. It proves nothing, and two
 * texts may share one.
 */
export function sumOf(text: string): string {
  let sum = 2_166_136_261;
  for (let at = 0; at < text.length; at += 1) {
    sum = Math.imul(sum ^ text.charCodeAt(at), 16_777_619);
  }
  return (sum >>> 0).toString(36);
}
