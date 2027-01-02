/**
 * Changes the page has shown and that would not reach the server if the
 * page were left now: a request too large for the browser to finish once
 * its page is gone, a paste written in several requests, a value typed in
 * a cell and not yet sent. A small change is finished by the browser
 * (`outlivingFetch`), and a move inside the app cuts no request: only
 * leaving the page itself (the tab closed, a reload, an address typed)
 * loses them, and while one is held the browser asks first, in its own
 * words.
 */
const unsent = { held: 0, letGo: false };

/** Holds the page until the answer is called; once, however often. */
export function holdUntilSent(): () => void {
  unsent.held += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    unsent.held -= 1;
  };
}

/** Whether a change would be lost if the page were left now. */
export function hasUnsentChanges(): boolean {
  return unsent.held > 0 && !unsent.letGo;
}

/**
 * Lets the page go without asking, whatever it holds: somebody else is signed
 * in, and who wrote it could no longer send it from here.
 */
export function letUnsentGo(): void {
  unsent.letGo = true;
}

/** Whether what the page holds was let go. */
export const unsentLetGo = () => unsent.letGo;

/** Runs `work` with the page held, whatever it ends in. */
export async function whileUnsent<T>(work: () => Promise<T>): Promise<T> {
  const release = holdUntilSent();
  try {
    return await work();
  } finally {
    release();
  }
}
