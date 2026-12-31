/**
 * Whether the row's panel takes the whole of its view, as the person last
 * chose. Kept in this browser only, like the sidebar's width.
 */
const STORAGE_KEY = "tableurdb_row_panel";
const WIDE = "wide";

export function readWidePanel(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === WIDE;
  } catch {
    return false;
  }
}

export function writeWidePanel(wide: boolean): void {
  try {
    if (wide) window.localStorage.setItem(STORAGE_KEY, WIDE);
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be blocked; the panel is still as asked on this page.
  }
}
