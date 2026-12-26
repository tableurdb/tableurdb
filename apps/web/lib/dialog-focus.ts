/** How long an action waits for its dialog before it goes on anyway. */
const DIALOG_CLOSES_MS = 500;

const openDialogs = () => document.querySelectorAll('[role="dialog"]').length;

/**
 * Runs `act` once the dialog on top has closed and given the keyboard back
 * to where it was opened: what takes the keyboard before is undone by the
 * dialog as it goes. It is watched rather than given a number of frames,
 * which a busy machine spends before the page is drawn again.
 */
export function onceDialogCloses(act: () => void): void {
  const open = openDialogs();
  const late = performance.now() + DIALOG_CLOSES_MS;
  const look = () => {
    if (openDialogs() >= open && performance.now() < late) {
      requestAnimationFrame(look);
      return;
    }
    // A dialog that is gone gives the keyboard back in the next frame.
    requestAnimationFrame(act);
  };
  requestAnimationFrame(look);
}
