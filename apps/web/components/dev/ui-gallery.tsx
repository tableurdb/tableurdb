/**
 * Every control of packages/ui, in each of its states, on one page: the
 * place to look after changing one (docs/brand.md). It answers at /dev/ui
 * in development (`pnpm dev`) and in the build `pnpm ui:shots` makes,
 * which captures it in light and dark; a release does not hold it, so
 * its words are not translated.
 *
 * The columns "Hover" and "Focus" are forced when the page is captured
 * (`data-force`, apps/web/e2e/shots.mts); here, point at them or Tab.
 */
import {
  AnchoredPopover,
  Avatar,
  Button,
  Checkbox,
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DatePicker,
  type DateValue,
  Dialog,
  DialogContent,
  DialogFooter,
  DragHandle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSection,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  MenuAt,
  entityHeading,
  Input,
  Kbd,
  Label,
  listHeading,
  ListPicker,
  Loading,
  notice,
  OptionBadge,
  parseDate,
  partHeading,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ReadOnly,
  ScrollArea,
  sectionHeading,
  Select,
  Sheet,
  Skeleton,
  SkeletonRows,
  SkeletonSections,
  SkeletonText,
  Spinner,
  Steps,
  TableScroll,
  Textarea,
  textLink,
  Tooltip,
} from "@tableurdb/ui";
import { Copy, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useTheme } from "../../lib/theme";

const STATES = [
  "Rest",
  "Hover",
  "Focus",
  "Disabled",
  "Error",
  "Read-only",
] as const;
type State = (typeof STATES)[number];

const TYPE = [
  ["micro", "11 px", "Capitals, counters, a colleague's name on a cell"],
  ["xs", "12 px", "What describes: metadata, hints, a field's label"],
  ["sm", "14 px", "What is read: cells, values, text, controls"],
  ["base", "16 px", "A dialog's title, a section's title on a page"],
  ["title", "20 px", "A record's title, a dashboard's"],
  ["display", "28 px", "A page's title"],
] as const;

const TYPE_CLASS: Record<(typeof TYPE)[number][0], string> = {
  micro: "text-micro",
  xs: "text-xs",
  sm: "text-sm",
  base: "text-base",
  title: "text-title",
  display: "text-display",
};

const TOKENS = [
  "--tdb-background",
  "--tdb-card",
  "--tdb-head",
  "--tdb-muted",
  "--tdb-foreground",
  "--tdb-muted-foreground",
  "--tdb-border",
  "--tdb-rule",
  "--tdb-strong-border",
  "--tdb-primary",
  "--tdb-accent",
  "--tdb-danger",
  "--tdb-warning",
  "--tdb-warning-surface",
  "--tdb-success",
  "--tdb-success-surface",
  "--tdb-selection",
  "--tdb-highlight",
  "--tdb-margin",
  "--tdb-ring",
] as const;

const COLOURS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
  "brown",
] as const;

const VARIANTS = ["default", "outline", "ghost", "danger"] as const;

/** What a state cell asks of the capture, and what it sets itself. */
function forced(state: State): string | undefined {
  if (state === "Hover") return "hover";
  if (state === "Focus") return "focus";
  return undefined;
}

const GALLERY_STEPS = [
  { id: "file", label: "File" },
  { id: "fields", label: "Fields" },
  { id: "preview", label: "Preview" },
  { id: "result", label: "Result" },
] as const;

function GallerySteps() {
  const [step, setStep] =
    useState<(typeof GALLERY_STEPS)[number]["id"]>("fields");
  return (
    <Steps
      label="Steps of the example"
      steps={GALLERY_STEPS}
      current={step}
      reachable={(id) => id !== "result"}
      onStep={setStep}
    />
  );
}

function Section(props: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="border-b border-rule py-6">
      <h2 className="text-base font-semibold">{props.title}</h2>
      {props.note ? (
        <p className="mt-1 text-xs text-muted-foreground">{props.note}</p>
      ) : null}
      <div className="mt-4">{props.children}</div>
    </section>
  );
}

/** A table of one control by state: a row per kind, a column per state. */
function States(props: {
  label: string;
  rows: readonly string[];
  states?: readonly State[];
  draw: (row: string, state: State) => ReactNode;
}) {
  const states = props.states ?? STATES;
  // Narrower than its states, the table scrolls in its own frame, by
  // keyboard too, and the page does not.
  return (
    <TableScroll label={props.label}>
      <table className="w-full min-w-160 border-collapse text-xs">
        <thead>
          <tr>
            <th className="w-28" />
            {states.map((state) => (
              <th
                key={state}
                scope="col"
                className="px-2 pb-2 text-left font-medium text-muted-foreground"
              >
                {state}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => (
            <tr key={row}>
              <th
                scope="row"
                className="py-2 pr-2 text-left font-medium text-muted-foreground"
              >
                {row}
              </th>
              {states.map((state) => (
                <td key={state} className="px-2 py-2 align-middle">
                  <div data-force={forced(state)}>
                    {state === "Read-only" ? (
                      <ReadOnly when>{props.draw(row, state)}</ReadOnly>
                    ) : (
                      props.draw(row, state)
                    )}
                  </div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

function ButtonStates() {
  return (
    <div className="flex flex-col gap-4">
      <States
        label="Buttons' states"
        rows={VARIANTS}
        states={["Rest", "Hover", "Focus", "Disabled", "Read-only"]}
        draw={(variant, state) => (
          <Button
            variant={variant as (typeof VARIANTS)[number]}
            disabled={state === "Disabled"}
          >
            Save
          </Button>
        )}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button size="xs">28 px, xs</Button>
        <Button size="sm">32 px, sm</Button>
        <Button>36 px, default</Button>
        <Tooltip content="More">
          <Button size="icon" variant="ghost" aria-label="More">
            <MoreHorizontal className="h-4 w-4" aria-hidden />
          </Button>
        </Tooltip>
        <Button variant="outline" size="sm">
          <Plus className="h-4 w-4" aria-hidden />
          With an icon
        </Button>
      </div>
    </div>
  );
}

function FieldStates() {
  const field = (kind: string, state: State) => {
    const common = {
      "aria-label": `${kind}, ${state}`,
      disabled: state === "Disabled",
      "aria-invalid": state === "Error" || undefined,
    };
    if (kind === "Input")
      return (
        <Input
          {...common}
          defaultValue="Book the venue"
          readOnly={state === "Read-only"}
        />
      );
    if (kind === "Select")
      return (
        <Select {...common} defaultValue="progress">
          <option value="todo">To do</option>
          <option value="progress">In progress</option>
        </Select>
      );
    if (kind === "Textarea")
      return (
        <Textarea
          {...common}
          defaultValue="A first line, then a second."
          readOnly={state === "Read-only"}
          className="min-h-14"
        />
      );
    return <Checkbox {...common} defaultChecked />;
  };
  return (
    <States
      label="Fields' states"
      rows={["Input", "Select", "Textarea", "Checkbox"]}
      draw={(kind, state) => field(kind, state)}
    />
  );
}

function DateStates() {
  const [value, setValue] = useState<DateValue | null>(parseDate("2026-12-05"));
  return (
    <States
      label="A date's states"
      rows={["Date"]}
      states={["Rest", "Hover", "Focus", "Error"]}
      draw={(_, state) => (
        <DatePicker
          aria-label={`Date, ${state}`}
          value={value}
          onChange={setValue}
          isInvalid={state === "Error"}
        />
      )}
    />
  );
}

function Pickers() {
  const [one, setOne] = useState<string[]>(["progress"]);
  const [search, setSearch] = useState("");
  const [nothing, setNothing] = useState("Quarterly report");
  const options = [
    {
      id: "todo",
      textValue: "To do",
      children: <OptionBadge color="gray">To do</OptionBadge>,
    },
    {
      id: "progress",
      textValue: "In progress",
      children: <OptionBadge color="blue">In progress</OptionBadge>,
    },
    {
      id: "review",
      textValue: "In review",
      children: <OptionBadge color="yellow">In review</OptionBadge>,
    },
    {
      id: "done",
      textValue: "Done",
      children: <OptionBadge color="green">Done</OptionBadge>,
    },
  ];
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="rounded-sm border border-border bg-card">
        <ListPicker
          label="Find an option"
          listLabel="Options"
          inputValue={search}
          onInputChange={setSearch}
          filter
          options={options}
          selectionMode="single"
          selected={one}
          onToggle={(id) => setOne([id])}
          empty="No option matches."
          className="max-h-56"
        />
      </div>
      <div className="rounded-sm border border-border bg-card">
        <Command label="Commands">
          <CommandInput placeholder="Table, view, base, row, or action" />
          <CommandList>
            <CommandGroup heading="Actions">
              <CommandItem>
                <Plus className="h-4 w-4" aria-hidden />
                Add a row
                <Kbd className="ml-auto">Shift Enter</Kbd>
              </CommandItem>
              <CommandItem>
                <Copy className="h-4 w-4" aria-hidden />
                Duplicate the view
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </div>
      <div className="rounded-sm border border-border bg-card">
        <Command label="Commands, nothing found">
          <CommandInput value={nothing} onValueChange={setNothing} />
          <CommandList>
            <CommandItem>Add a row</CommandItem>
          </CommandList>
          <CommandStatus empty="No table, base, or action matches." />
        </Command>
      </div>
    </div>
  );
}

function Overlays() {
  const [dialog, setDialog] = useState(false);
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [beside, setBeside] = useState(false);
  const besideRef = useRef<HTMLParagraphElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="outline" onClick={() => setDialog(true)}>
        Open a dialog
      </Button>
      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent
          title="Rename the view"
          description="The name its tab shows, for everyone who reads the table."
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="gallery-name">Name</Label>
            <Input id="gallery-name" defaultValue="By status" />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialog(false)}>
              Cancel
            </Button>
            <Button onClick={() => setDialog(false)}>Rename</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Button variant="outline" onClick={() => setSheet(true)}>
        Open a sheet
      </Button>
      {sheet ? (
        <Sheet label="A sheet" onClose={() => setSheet(false)}>
          <p className="p-4 text-sm">
            A sheet covers a narrow screen from its side.
          </p>
        </Sheet>
      ) : null}
      <Popover>
        <PopoverTrigger>
          <Button variant="outline">Open a popover</Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-3 text-sm">
          A popover holds a short form or a choice.
        </PopoverContent>
      </Popover>
      <Button variant="outline" onClick={() => setBeside(true)}>
        Open a popover beside a value
      </Button>
      <p ref={besideRef} className="text-sm">
        A value
      </p>
      {beside ? (
        <AnchoredPopover
          anchor={besideRef}
          aria-label="A value"
          onClose={() => setBeside(false)}
          className="w-64 p-3 text-sm"
        >
          It opens beside what it changes, whatever asked for it.
        </AnchoredPopover>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">Open a menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuSection title="Data">
            <DropdownMenuItem>Import a file</DropdownMenuItem>
            <DropdownMenuItem>Export</DropdownMenuItem>
            <DropdownMenuItem disabled>Print</DropdownMenuItem>
          </DropdownMenuSection>
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Row height</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>Short</DropdownMenuItem>
              <DropdownMenuItem>Tall</DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger>
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete the view
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        variant="outline"
        onClick={(event) => setPoint({ x: event.clientX, y: event.clientY })}
      >
        Open a menu where it is pressed
      </Button>
      <MenuAt point={point} onClose={() => setPoint(null)} aria-label="A mark">
        <DropdownMenuItem>See the rows</DropdownMenuItem>
        <DropdownMenuItem>Filter by it</DropdownMenuItem>
      </MenuAt>
      <ContextMenu>
        <ContextMenuTrigger>
          <span className="inline-flex h-9 items-center rounded-md border border-dashed border-border px-3 text-sm text-muted-foreground">
            Right-click here
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem>Copy</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem danger>Delete the row</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      <Tooltip content="A hint, on hover and on focus">
        <Button variant="ghost">Hover for a tooltip</Button>
      </Tooltip>
    </div>
  );
}

export function UiGallery() {
  const { theme, setTheme } = useTheme();
  // The page scrolls in its own frame, as the app's pages do: an open
  // overlay stops the document's scroll, and leaves this one where it is.
  return (
    <div className="h-dvh overflow-y-auto">
      <main className="mx-auto flex w-full max-w-6xl flex-col px-4 py-8 md:px-8">
        <header className="flex items-end justify-between gap-4 border-b border-rule pb-6">
          <div>
            <h1 className="text-display font-semibold">Controls</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              packages/ui, each control in each of its states (docs/brand.md).
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="gallery-theme">Theme</Label>
            <Select
              id="gallery-theme"
              value={theme}
              onChange={(event) => setTheme(event.target.value as typeof theme)}
              className="w-36"
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </Select>
          </div>
        </header>

        <Section title="Type">
          <dl className="flex flex-col gap-2">
            {TYPE.map(([name, size, use]) => (
              <div
                key={name}
                className="grid grid-cols-[6rem_4rem_1fr] items-baseline gap-4"
              >
                <dt className="font-mono text-xs text-muted-foreground">
                  {name}
                </dt>
                <dd className="text-xs text-muted-foreground tabular-nums">
                  {size}
                </dd>
                <dd className={TYPE_CLASS[name]}>{use}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section
          title="Colours"
          note="The theme's tokens, then the options' colours and a colour rule's band."
        >
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
            {TOKENS.map((token) => (
              <li key={token} className="flex items-center gap-2 text-xs">
                <span
                  className="h-6 w-6 shrink-0 rounded-sm border border-border"
                  style={{ background: `var(${token})` }}
                />
                <span className="font-mono">{token}</span>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap gap-2">
            {COLOURS.map((colour) => (
              <OptionBadge key={colour} color={colour}>
                {colour}
              </OptionBadge>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-1 sm:grid-cols-5">
            {COLOURS.map((colour) => (
              <div
                key={colour}
                className={`row-tint-${colour} border border-rule bg-card px-3 py-1.5 text-sm`}
              >
                {colour}
              </div>
            ))}
          </div>
        </Section>

        <Section title="Buttons">
          <ButtonStates />
        </Section>

        <Section
          title="Fields"
          note="Error is aria-invalid; Read-only is a region only read (ReadOnly)."
        >
          <FieldStates />
        </Section>

        <Section title="Date">
          <DateStates />
        </Section>

        <Section title="Lists to pick from">
          <Pickers />
        </Section>

        <Section title="Marks">
          <div className="flex flex-wrap items-center gap-4">
            <Avatar name="Avery Martin" />
            <Avatar name="Sam Rivera" />
            <Avatar name="Noor Haddad" />
            <Kbd>Ctrl K</Kbd>
            <Spinner />
            <DragHandle label="Move the card" />
          </div>
        </Section>

        <Section
          title="Waiting"
          note="What a page, a list or a panel draws while it waits: nothing for 150 ms, then the shape of what comes. The spinner above is for a button at work and the app's first load."
        >
          <div className="grid gap-6 md:grid-cols-2">
            <Loading label="Loading the example">
              <Skeleton className="h-9 w-48" />
            </Loading>
            <SkeletonText lines={3} />
            <SkeletonRows rows={3} columns={3} />
            <SkeletonSections sections={1} className="md:col-span-2" />
          </div>
        </Section>

        <Section
          title="Headings"
          note="A heading is drawn by its role, whatever its level: a section of a page, a part of it, an entity's name (it breaks, never cut), the label ruled over one of the index's lists."
        >
          <div className="flex flex-col gap-3">
            <h3 className={sectionHeading()}>A section of a page</h3>
            <h4 className={partHeading()}>A part of a section</h4>
            <h3 className={entityHeading()}>
              An entity's name, such as Northwind's quarterly forecast
            </h3>
            <h3 className={listHeading()}>Recently opened</h3>
          </div>
        </Section>
        <Section
          title="Text longer than its place"
          note="It scrolls there, and takes Tab only while it does, so that the arrows read it to its end."
        >
          <ScrollArea label="Before tax" className="h-16 max-w-sm text-sm">
            <p>
              Every amount is before tax. Orders are counted on the day they are
              made, returns on the day they come back, and what a shop keeps for
              a customer is counted once it is paid for.
            </p>
          </ScrollArea>
        </Section>
        <Section
          title="Notices"
          note="What a page warns of, alike everywhere: the warning's surface and its border, not its text's colour alone. A place changes only what it needs, such as a smaller text under a form."
        >
          <div className="flex flex-col gap-3">
            <p className={notice()}>
              Another database uses this file storage: files nothing names any
              more are kept meanwhile.
            </p>
            <p className={notice("text-xs")}>
              Under a form, a notice keeps the form's smaller text.
            </p>
          </div>
        </Section>
        <Section
          title="Links"
          note="What reads as a link, a button that acts as one included, is underlined at rest, so it is told from the text around it by more than its colour."
        >
          <p className="text-sm">
            No account yet?{" "}
            <button type="button" className={textLink()}>
              Create one
            </button>
          </p>
        </Section>

        <Section
          title="Steps"
          note="A page of numbered steps, each at its own address: an import, a new base. A step done or reached is a button; one not reached yet is text."
        >
          <GallerySteps />
        </Section>

        <Section
          title="Overlays"
          note="Each opens on its trigger: a dialog, a sheet, a popover, a menu, a context menu, a tooltip."
        >
          <Overlays />
        </Section>
      </main>
    </div>
  );
}
