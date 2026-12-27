/** What the panel shows under a row's fields, a tab each. */
export const SIDE_TABS = ["comments", "proposals", "history"] as const;
export type SideTab = (typeof SIDE_TABS)[number];

/**
 * A tab of a row's panel, as something asks for it: `propose` opens the form
 * of a proposal with it, `field` shows what is said of that field alone, or
 * what it held.
 */
export type PanelTab =
  | { tab: "proposals"; propose?: true }
  | { tab: "comments" | "history"; field: string };

/** A row opened on one of its tabs: a new one each time it is asked. */
export type PanelAsk = PanelTab & { rowId: string };

/** The tab an arrow key goes to: the next or the one before, around. */
export function sideTabBeside(tab: SideTab, step: 1 | -1): SideTab {
  const at = SIDE_TABS.indexOf(tab);
  return (
    SIDE_TABS[(at + step + SIDE_TABS.length) % SIDE_TABS.length] ?? "comments"
  );
}
