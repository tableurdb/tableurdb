import { useLingui } from "@lingui/react/macro";
import { useKeyNames } from "../../lib/key-names";

/** The shortcuts the command palette shows beside a command. */
export type ShortcutId = "palette" | "help" | "undo" | "redo" | "replace";

type Shortcut = {
  id?: ShortcutId;
  keys: readonly string[];
  label: string;
  /** A second shortcut the line names in its words (redo, in undo's). */
  also?: { id: ShortcutId; keys: readonly string[] };
};

export type ShortcutGroup = { title: string; items: readonly Shortcut[] };

/**
 * Every shortcut of the app, in one list: the keyboard help draws it whole,
 * and the command palette shows a command's keys from it.
 */
export function useShortcutList(): readonly ShortcutGroup[] {
  const { t } = useLingui();
  const keys = useKeyNames();
  const { mod, alt, shift, enter, escape, space, home, end } = keys;
  return [
    {
      title: t`Everywhere`,
      items: [
        {
          id: "palette",
          keys: [mod, "K"],
          label: t`Find a base, a table, or an action`,
        },
        {
          id: "help",
          keys: [mod, "/"],
          label: t`Show this help (or ?, outside a cell)`,
        },
      ],
    },
    {
      title: t`Grid: moving`,
      items: [
        { keys: ["↑", "↓", "←", "→"], label: t`Move between cells` },
        { keys: [mod, "↑ ↓ ← →"], label: t`Jump to the edge of the grid` },
        { keys: [shift, "↑ ↓ ← →"], label: t`Extend the selection` },
        {
          keys: [shift, home, end],
          label: t`Extend it to the start or end of the row`,
        },
        { keys: [shift, "Page ↑", "Page ↓"], label: t`Extend it by 15 rows` },
        {
          keys: ["Tab"],
          label: t`Next cell (${shift}: previous); at either end of the row, leaves the grid`,
        },
        {
          keys: [home, end],
          label: t`Start or end of the row (${mod}: of the grid)`,
        },
        { keys: ["Page ↑", "Page ↓"], label: t`Move up or down 15 rows` },
        { keys: [mod, "A"], label: t`Select all` },
      ],
    },
    {
      title: t`Grid: editing`,
      items: [
        {
          keys: [enter],
          label: t`Edit the cell (or F2); typing replaces the value`,
        },
        {
          keys: [mod, enter],
          label: t`In a long text, end editing (${enter}: a new line)`,
        },
        { keys: [escape], label: t`Cancel editing, or drop the selection` },
        {
          keys: [keys.delete, keys.backspace],
          label: t`Clear the selected cells`,
        },
        {
          keys: [mod, "C"],
          label: t`Copy (${mod} V pastes, even from a spreadsheet)`,
        },
        { keys: [mod, "D"], label: t`Fill down` },
        {
          id: "replace",
          // A Mac keeps ⌘ H for itself; the grid takes both.
          keys: mod === "⌘" ? [mod, shift, "H"] : [mod, "H"],
          label: t`Find and replace`,
        },
        {
          id: "undo",
          keys: [mod, "Z"],
          label: t`Undo (${mod} ${shift} Z or ${mod} Y: redo)`,
          also: { id: "redo", keys: [mod, shift, "Z"] },
        },
        {
          keys: [space],
          label: t`Open the row (or ${shift} ${enter})`,
        },
        { keys: [shift, "F2"], label: t`Comment on the cell` },
        {
          keys: [shift, "F10"],
          label: t`The cell's menu: insert, move, continue a series`,
        },
        {
          keys: [alt, "↓"],
          label: t`The field's menu: move it, set its width, sort`,
        },
      ],
    },
    {
      title: t`List`,
      items: [
        {
          keys: ["↑", "↓"],
          label: t`Move between rows (← folds one, → unfolds it)`,
        },
        { keys: [enter], label: t`Open the row` },
        {
          keys: [alt, shift, "↑ ↓"],
          label: t`Move the row up or down among those beside it`,
        },
        {
          keys: [alt, shift, "→"],
          label: t`Move it under the row before it`,
        },
        {
          keys: [alt, shift, "←"],
          label: t`Move it out of the row it is under`,
        },
      ],
    },
    {
      title: t`Comments`,
      items: [{ keys: [mod, enter], label: t`Send the comment; @ to mention` }],
    },
  ];
}

/** A shortcut's keys by its id, as the list says them. */
export function shortcutKeys(
  groups: readonly ShortcutGroup[],
  id: ShortcutId,
): readonly string[] | undefined {
  for (const group of groups) {
    for (const item of group.items) {
      if (item.id === id) return item.keys;
      if (item.also?.id === id) return item.also.keys;
    }
  }
  return undefined;
}
