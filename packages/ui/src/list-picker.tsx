/**
 * A list to pick from, filtered by typing (React Aria's Autocomplete over
 * a ListBox, ADR 0012). Focus stays in the search field while the arrows
 * move through the options (`aria-activedescendant`); Enter or a click
 * picks one, and each option says whether it is chosen. The search and
 * the list scroll together, the search on top: a keyboard reaches the
 * region it scrolls in through its field, so the list needs no tab stop
 * of its own (axe's scrollable-region-focusable).
 */
import { Check } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import {
  Autocomplete,
  Input as AriaInput,
  ListBox,
  ListBoxItem,
  TextField,
  useFilter,
  type Selection,
} from "react-aria-components";
import { cn } from "./cn";
import { typeIn } from "./type-in";

export type PickerOption = {
  id: string;
  /** What typing matches, and what a screen reader reads. */
  textValue: string;
  children: ReactNode;
  /** Drawn before the option's name. */
  icon?: ReactNode;
  /**
   * A line under the name. It is part of what the option is called, as
   * everything written on it is (WCAG 2.5.3, label in name).
   */
  description?: ReactNode;
};

type ListPickerProps = {
  /** The search field's name, also its placeholder. */
  label: string;
  /** The list's name. */
  listLabel: string;
  inputValue: string;
  onInputChange: (text: string) => void;
  /** What was typed to open the list: the search starts with it. */
  typed?: string | undefined;
  /** Filters the options by what is typed; off when the caller did. */
  filter?: boolean;
  options: readonly PickerOption[];
  selectionMode: "single" | "multiple";
  selected: readonly string[];
  /** The option picked, or unpicked. */
  onToggle: (id: string) => void;
  /** Shown when no option is listed. */
  empty: ReactNode;
  /** The region's, where the search and the list scroll: its height. */
  className?: string;
};

export function ListPicker(props: ListPickerProps) {
  const { contains } = useFilter({ sensitivity: "base" });
  const { selected, onToggle, typed, inputValue, filter } = props;
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (typed && search.current) typeIn(search.current, typed);
  }, [typed]);
  // Enter picks the first option that matches what is typed. The library goes
  // to it when what is typed changes the list; left as it was, a base's only
  // person, no option was chosen, and Enter did nothing. A list its caller
  // filters still holds the options of what was typed before.
  const before = useRef(inputValue);
  useEffect(() => {
    const longer = inputValue.length > before.current.length;
    before.current = inputValue;
    if (!filter || !longer) return;
    // The library's own choice is drawn first.
    queueMicrotask(() => {
      if (list.current?.querySelector("[data-focused]") !== null) return;
      search.current?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }, [inputValue, filter]);
  const change = (keys: Selection) => {
    if (keys === "all") return;
    const next = new Set([...keys].map(String));
    const toggled =
      [...next].find((id) => !selected.includes(id)) ??
      selected.find((id) => !next.has(id));
    if (toggled !== undefined) onToggle(toggled);
  };
  return (
    <Autocomplete
      inputValue={inputValue}
      onInputChange={props.onInputChange}
      filter={
        filter ? (text, typed) => contains(text, typed.trim()) : undefined
      }
    >
      {/* An option brought into view stops under the search, not behind it. */}
      <div
        className={cn("min-h-0 scroll-pt-9 overflow-y-auto", props.className)}
      >
        <TextField
          aria-label={props.label}
          autoFocus
          className="sticky top-0 z-lifted flex bg-card"
        >
          <AriaInput
            ref={search}
            placeholder={props.label}
            className="h-9 w-full border-b border-border bg-transparent px-3 text-sm outline-none"
          />
        </TextField>
        <ListBox
          ref={list}
          aria-label={props.listLabel}
          items={props.options}
          selectionMode={props.selectionMode}
          selectedKeys={new Set(selected)}
          onSelectionChange={change}
          escapeKeyBehavior="none"
          renderEmptyState={() => (
            <div className="px-2 py-2 text-sm text-muted-foreground">
              {props.empty}
            </div>
          )}
          className="p-1 outline-none"
        >
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.textValue}
              className="flex cursor-default items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[focused]:bg-marked data-[hovered]:bg-marked"
            >
              {({ isSelected }) => (
                <>
                  <span className="flex min-w-0 flex-1 items-center gap-2">
                    {option.description === undefined ? (
                      option.children
                    ) : (
                      <>
                        {option.icon}
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate">{option.children}</span>
                          <span className="truncate text-xs text-muted-foreground">
                            {option.description}
                          </span>
                        </span>
                      </>
                    )}
                  </span>
                  {isSelected ? (
                    <Check
                      className="h-4 w-4 shrink-0 text-primary"
                      aria-hidden
                    />
                  ) : null}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </div>
    </Autocomplete>
  );
}
